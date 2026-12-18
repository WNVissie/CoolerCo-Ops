-- =====================================================================
-- 088  Scan flow per client, with a warehouse override
-- Wanda 18 Dec 2026 ("lets include that as configurable workflow"): management asked for an option
-- where the cooler is only scanned at the store. Three levels, set per client with a warehouse override,
-- checked per case on the truck (one truck carries several clients' cases):
--   pick_load_store  (default, today's flow): the warehouse picks a specific cooler, the driver scans it
--                    onto the truck and scans it at the store.
--   load_store       no specific pick. The load scan becomes the pick: the driver loads any cooler of the
--                    requested family and that scan picks it for the case (ASSET PICKED goes to COM).
--   store_only       no pick, no load scan. The warehouse saves a load count by model per route, the store
--                    scan checks the model and makes the pick, and a day-end check compares the load count
--                    with the coolers scanned at stores plus the coolers returned.
-- Changes:
--   1. Table coolerco_scan_flow (client_code, warehouse_code null = client default, level).
--      No row = pick_load_store, so nothing changes for any warehouse until a level is chosen.
--   2. coolerco_scan_flow_level / _for_case / _for_routes / coolerco_scan_flows / coolerco_scan_flow_set
--      (admins only, logged in coolerco_engine_log).
--   3. coolerco_field_load_scans.flow_note. The load scan check (069) accepts a cooler of the requested
--      family for a load_store or store_only case that has no pick yet (reason 'load_as_pick'), and the
--      load post makes the pick before the load movement.
--   4. Job card trigger coolerco_job_card_flow_pick (runs before coolerco_job_card_rules): a Deliver or
--      Replacement scanned at the store with no pick yet makes the pick first (source store_scan), so
--      ASSET PICKED queues before SERVICE COMPLETE.
--   5. Table coolerco_route_load_counts + coolerco_route_load_count_set / coolerco_route_load_check
--      (load count by model, coolers returned, day-end gap).
--   6. coolerco_scan_flow_model_check(case, code): model check at the store.
-- RouteIQ preparation is only written when the pick_writes_routing switch is on (TEST), as today.
-- Never writes COM cases or assets_live. Old functions saved in coolerco_fn_backup (script 088).
-- Plain ASCII. Safe to run twice. TEST first.
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '088', x.fn, x.def, now()
from (
  select 'coolerco_trg_load_scan_check' as fn, pg_get_functiondef('public.coolerco_trg_load_scan_check()'::regprocedure) as def
  union all select 'coolerco_trg_load_scan_post', pg_get_functiondef('public.coolerco_trg_load_scan_post()'::regprocedure)
) x
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '088' and b.fn = x.fn);

-- 1. the setting -------------------------------------------------------
create table if not exists public.coolerco_scan_flow (
  id uuid primary key default gen_random_uuid(),
  client_code text not null,
  warehouse_code text,
  level text not null check (level in ('pick_load_store', 'load_store', 'store_only')),
  updated_at timestamptz not null default now(),
  updated_by text
);
create unique index if not exists coolerco_scan_flow_key on public.coolerco_scan_flow (client_code, coalesce(warehouse_code, ''));
alter table public.coolerco_scan_flow enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coolerco_scan_flow' and policyname = 'coolerco_scan_flow_read') then
    create policy coolerco_scan_flow_read on public.coolerco_scan_flow for select to authenticated using (true);
  end if;
end $$;
revoke all on public.coolerco_scan_flow from anon;

-- a case's client: CoolerCo cases carry it; COM cases are Magnum
create or replace function public.coolerco_scan_flow_client(p_case text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select k.client_code from public.coolerco_cases k where k.case_number = p_case and k.client_code is not null limit 1), 'MAGNUM')
$$;

create or replace function public.coolerco_scan_flow_level(p_client text, p_wh text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  with w as (
    select coalesce((select s.warehouse_code from public.coolerco_warehouse_settings s
                      where nullif(p_wh, '') in (s.warehouse_code, s.com_name) limit 1), nullif(p_wh, '')) as code
  )
  select coalesce(
    (select f.level from public.coolerco_scan_flow f, w where f.client_code = upper(p_client) and f.warehouse_code = w.code limit 1),
    (select f.level from public.coolerco_scan_flow f where f.client_code = upper(p_client) and f.warehouse_code is null limit 1),
    'pick_load_store')
$$;

create or replace function public.coolerco_scan_flow_for_case(p_case text, p_route uuid default null)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select public.coolerco_scan_flow_level(public.coolerco_scan_flow_client(p_case),
    coalesce((select k.warehouse_code from public.coolerco_cases k where k.case_number = p_case limit 1),
             (select r.warehouse_group from public.routing_routes r where r.id = p_route),
             (select r.warehouse_group from public.routing_route_stops s join public.routing_routes r on r.id = s.route_id
               where s.case_number = p_case order by r.route_date desc limit 1),
             (select c.warehouse_workshop from public.cases c where c.case_number = p_case limit 1)))
$$;

-- Field app and Picking: the level of every case on the routes
create or replace function public.coolerco_scan_flow_for_routes(p_routes uuid[])
returns table (route_id uuid, case_number text, client_code text, level text)
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct on (s.route_id, s.case_number) s.route_id, s.case_number,
         public.coolerco_scan_flow_client(s.case_number),
         public.coolerco_scan_flow_for_case(s.case_number, s.route_id)
    from public.routing_route_stops s
    left join public.routing_route_versions v on v.id = s.route_version_id
   where s.route_id = any(p_routes) and s.case_number is not null and (v.id is null or v.is_current)
   order by s.route_id, s.case_number, v.is_current desc nulls last
$$;

create or replace function public.coolerco_scan_flows()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'can_edit', public.coolerco_has_role(array['system_admin', 'administrator']),
    'clients', coalesce((select jsonb_agg(jsonb_build_object('code', c.code, 'name', c.name, 'system_of_record', c.system_of_record) order by c.name)
                           from public.coolerco_clients c), '[]'::jsonb),
    'warehouses', coalesce((select jsonb_agg(jsonb_build_object('code', s.warehouse_code, 'name', coalesce(s.com_name, s.warehouse_code)) order by coalesce(s.com_name, s.warehouse_code))
                              from public.coolerco_warehouse_settings s), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('client', f.client_code, 'warehouse', f.warehouse_code, 'level', f.level,
                                                          'updated_at', f.updated_at, 'updated_by', f.updated_by) order by f.client_code, f.warehouse_code nulls first)
                        from public.coolerco_scan_flow f), '[]'::jsonb))
$$;

-- p_level null or '' removes the row (client default = today's flow; warehouse = follows the client)
create or replace function public.coolerco_scan_flow_set(p_client text, p_wh text, p_level text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wh text := nullif(trim(coalesce(p_wh, '')), ''); v_lv text := nullif(trim(coalesce(p_level, '')), ''); v_old text;
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator']) then raise exception 'Only administrators change this'; end if;
  if not exists (select 1 from public.coolerco_clients where code = upper(p_client)) then raise exception 'Unknown client %', p_client; end if;
  if v_wh is not null and not exists (select 1 from public.coolerco_warehouse_settings where warehouse_code = v_wh) then raise exception 'Unknown warehouse %', v_wh; end if;
  if v_lv is not null and v_lv not in ('pick_load_store', 'load_store', 'store_only') then raise exception 'Unknown level %', v_lv; end if;
  select level into v_old from public.coolerco_scan_flow where client_code = upper(p_client) and coalesce(warehouse_code, '') = coalesce(v_wh, '');
  if v_lv is null then
    delete from public.coolerco_scan_flow where client_code = upper(p_client) and coalesce(warehouse_code, '') = coalesce(v_wh, '');
  else
    insert into public.coolerco_scan_flow (client_code, warehouse_code, level, updated_at, updated_by)
    values (upper(p_client), v_wh, v_lv, now(), coalesce(auth.jwt() ->> 'email', 'admin'))
    on conflict (client_code, coalesce(warehouse_code, '')) do update set level = excluded.level, updated_at = now(), updated_by = excluded.updated_by;
  end if;
  insert into public.coolerco_engine_log (case_number, event, source, result)
  values (null, 'scan_flow_set', 'admin', jsonb_build_object('client', upper(p_client), 'warehouse', v_wh, 'from', v_old, 'to', v_lv,
                                                            'by', coalesce(auth.jwt() ->> 'email', 'admin')));
  return true;
end $$;

-- 2. finding the cooler for a case without a pick -----------------------
-- Is there a pick for this case already (any client)?
create or replace function public.coolerco_scan_flow_has_pick(p_case text, p_route uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.coolerco_client_picks p where p.case_number = p_case and p.released_at is null)
      or exists (select 1 from public.routing_warehouse_preparation w where w.case_number = p_case and (p_route is null or w.route_id = p_route)
                  and coalesce(w.picked, false) and w.selected_asset_name is not null)
      or exists (select 1 from public.coolerco_asset_movements m where m.case_number = p_case and m.movement = 'pick' and not coalesce(m.reversed, false)
                  and (p_route is null or m.route_id = p_route or m.route_id is null))
$$;

-- p_strict: the load scan only takes a ready cooler of the requested family in this warehouse.
-- Not strict (store scan): the cooler is already at the store, so any cooler that can be found is taken
-- and what does not fit is kept as the exception.
-- Returns {ok, client, asset, asset_json (Magnum), problems[], reason}
create or replace function public.coolerco_scan_flow_match(p_route uuid, p_case text, p_code text, p_strict boolean)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_code text := upper(trim(coalesce(p_code, ''))); v_client text := public.coolerco_scan_flow_client(p_case);
        k public.coolerco_cases; a public.coolerco_assets; v_name text; chk jsonb; v_probs text[]; v_match boolean;
begin
  if v_code = '' then return jsonb_build_object('ok', false, 'reason', 'no_code'); end if;
  if public.coolerco_is_self_managed(v_client) then
    select * into k from public.coolerco_cases where case_number = p_case;
    select * into a from public.coolerco_assets where client_code = v_client and (upper(asset_number) = v_code or upper(coalesce(serial_number, '')) = v_code) limit 1;
    if not found then return jsonb_build_object('ok', false, 'reason', 'asset_not_found'); end if;
    v_probs := '{}';
    if a.warehouse_code is distinct from k.warehouse_code then v_probs := v_probs || 'other_wh'::text; end if;
    if a.location_type <> 'Warehouse' or a.status not ilike '%ready%' then v_probs := v_probs || 'not_ready'::text; end if;
    if exists (select 1 from public.coolerco_client_picks x where x.client_code = a.client_code and x.asset_number = a.asset_number and x.released_at is null and x.case_number <> p_case)
      then v_probs := v_probs || 'reserved_elsewhere'::text; end if;
    v_match := public.coolerco_model_matches(v_client, a.model_code, k.requested_product_base);
    if not v_match then v_probs := v_probs || 'family'::text; end if;
    if p_strict and cardinality(v_probs) > 0 then
      return jsonb_build_object('ok', false, 'reason', v_probs[1], 'problems', to_jsonb(v_probs), 'asset', a.asset_number); end if;
    return jsonb_build_object('ok', true, 'client', v_client, 'asset', a.asset_number, 'model_match', v_match, 'problems', to_jsonb(v_probs));
  end if;
  -- Magnum: COM coolers (UAT coolers for UAT cases)
  select x.name into v_name from public.coolerco_pick_assets x
   where x.is_uat = (p_case like 'UAT-%') and v_code in (upper(x.name), upper(coalesce(x.bar_code, '')), upper(coalesce(x.local_code, ''))) limit 1;
  if v_name is null then return jsonb_build_object('ok', false, 'reason', 'asset_not_found'); end if;
  chk := public.coolerco_pick_problems(p_route, p_case, v_name);
  if chk ? 'error' then return jsonb_build_object('ok', false, 'reason', chk ->> 'error', 'asset', v_name); end if;
  v_probs := array(select jsonb_array_elements_text(chk -> 'hard')) || array(select jsonb_array_elements_text(chk -> 'soft'));
  if p_strict and (jsonb_array_length(chk -> 'hard') > 0 or v_probs && array['family', 'reserved_elsewhere']) then
    return jsonb_build_object('ok', false, 'reason',
             coalesce((select h from unnest(v_probs) h where h in ('at_pos', 'other_wh', 'family', 'reserved_elsewhere') limit 1), v_probs[1]),
             'problems', to_jsonb(v_probs), 'asset', v_name); end if;
  return jsonb_build_object('ok', true, 'client', 'MAGNUM', 'asset', v_name, 'asset_json', chk -> 'asset', 'problems', to_jsonb(v_probs));
end $$;

-- make the pick for a case (load scan or store scan). No role check: only called from the triggers.
create or replace function public.coolerco_scan_flow_make_pick(p_route uuid, p_case text, p_m jsonb, p_how text, p_source text, p_by text, p_at timestamptz)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_client text := p_m ->> 'client'; v_asset text := p_m ->> 'asset'; k public.coolerco_cases; a public.coolerco_assets;
        v_mv uuid; v_stop uuid; v_wh text; v_exc text; v_type text; v_how text;
begin
  v_how := case when p_how in ('camera', 'scanner', 'typed') then p_how else 'scanner' end;
  v_exc := nullif(array_to_string(array(select jsonb_array_elements_text(coalesce(p_m -> 'problems', '[]'::jsonb))), ','), '');
  perform pg_advisory_xact_lock(hashtext('coolerco_scan_flow_pick:' || p_case));
  if public.coolerco_scan_flow_has_pick(p_case, p_route) then return null; end if;
  if v_client <> 'MAGNUM' then
    select * into k from public.coolerco_cases where case_number = p_case;
    select * into a from public.coolerco_assets where client_code = v_client and asset_number = v_asset;
    if not found then return null; end if;
    select s.id into v_stop from public.routing_route_stops s join public.routing_route_versions v on v.id = s.route_version_id and v.is_current
     where s.case_number = p_case and (p_route is null or s.route_id = p_route) limit 1;
    insert into public.coolerco_client_picks (client_code, route_id, stop_id, case_number, asset_number, warehouse_code, model_match, reason, how, status_before)
    values (v_client, p_route, v_stop, p_case, a.asset_number, k.warehouse_code, coalesce((p_m ->> 'model_match')::boolean, true),
            case when p_source = 'store_scan' then 'Scanned at the store' else 'Load scan picked it' end, v_how, a.status);
    update public.coolerco_assets set status = 'Picked', updated_at = now(), updated_by = coalesce(p_by, 'Field app') where id = a.id;
    update public.coolerco_cases set asset_delivered = a.asset_number, updated_at = now() where case_number = p_case;
    insert into public.coolerco_asset_movements (asset, movement, warehouse, route_id, case_number, how, expected, exception, by_label, at,
           client_code, case_type, movement_code, asset_role, from_kind, from_code, to_kind, to_code, status_before, status_after, source, details)
    values (a.asset_number, 'pick', k.warehouse_code, p_route, p_case, v_how, v_exc is null, v_exc, coalesce(p_by, 'Field app'), coalesce(p_at, now()),
            v_client, k.case_type, case when exists (select 1 from public.coolerco_movement_types where code = 'CC-PICK') then 'CC-PICK' end, 'delivered',
            'warehouse', k.warehouse_code, 'picked', k.warehouse_code, a.status, 'Picked', p_source, jsonb_build_object('flow', p_source))
    returning id into v_mv;
    insert into public.coolerco_case_events (case_number, event_type, from_status, to_status, notes, actor_type, actor_label)
    values (p_case, 'picked', k.status_reason, k.status_reason,
            'Cooler ' || a.asset_number || case when p_source = 'store_scan' then ' scanned at the store (no pick before)' else ' picked by the load scan' end,
            'staff', coalesce(p_by, 'Field app'));
    return v_mv;
  end if;
  -- Magnum
  if public.coolerco_pick_writes_on() and p_m ? 'asset_json' then
    -- TEST / UAT: same as a warehouse pick (RouteIQ preparation + pick movement -> 'picked' rules -> ASSET PICKED)
    perform public.coolerco_pick_write(p_route, p_case, p_m -> 'asset_json', true, v_how, null, v_exc, null, v_exc is null);
    select m.id into v_mv from public.coolerco_asset_movements m
     where m.case_number = p_case and m.movement = 'pick' and m.asset = v_asset order by m.at desc limit 1;
    if v_mv is not null then
      update public.coolerco_asset_movements set details = coalesce(details, '{}'::jsonb) || jsonb_build_object('flow', p_source) where id = v_mv;
    end if;
    return v_mv;
  end if;
  -- switch off (production): CoolerCo keeps the pick, RouteIQ is not written
  select warehouse_group into v_wh from public.routing_routes where id = p_route;
  select case_type into v_type from public.cases where case_number = p_case limit 1;
  insert into public.coolerco_asset_movements (asset, bar_code, movement, warehouse, route_id, case_number, case_type, client_code, asset_role,
         how, expected, exception, by_label, at, source, details)
  values (v_asset, p_m #>> '{asset_json,bar_code}', 'pick', v_wh, p_route, p_case, v_type, 'MAGNUM', 'delivered',
          v_how, v_exc is null, v_exc, coalesce(p_by, 'Field app'), coalesce(p_at, now()), p_source, jsonb_build_object('flow', p_source))
  returning id into v_mv;
  perform public.coolerco_case_apply_event(p_case, 'picked', p_source, v_mv,
          jsonb_build_object('delivered', v_asset, 'route_id', p_route), coalesce(p_at, now()),
          case when p_source = 'store_scan' then 'Scanned at the store' else 'Picked by the load scan' end || ' - ' || v_asset);
  return v_mv;
end $$;
revoke all on function public.coolerco_scan_flow_make_pick(uuid, text, jsonb, text, text, text, timestamptz) from public, anon, authenticated;

-- 3. load truck ----------------------------------------------------------
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'coolerco_field_load_scans' and column_name = 'flow_note') then
    alter table public.coolerco_field_load_scans add column flow_note text;
  end if;
end $$;

create or replace function public.coolerco_trg_load_scan_check()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_code text := upper(trim(coalesce(new.scanned_code, ''))); r record; c record; m jsonb; v_first jsonb;
begin
  new.created_by := coalesce(new.created_by, auth.uid());
  -- Tiger / Demo: active CoolerCo pick on this route (cooler number or serial)
  select p.case_number, p.asset_number, p.client_code into r
    from public.coolerco_client_picks p
    left join public.coolerco_assets a on a.client_code = p.client_code and a.asset_number = p.asset_number
   where p.route_id = new.route_id and p.released_at is null
     and (upper(p.asset_number) = v_code or upper(coalesce(a.serial_number, '')) = v_code)
   order by (p.case_number = new.case_number) desc nulls last limit 1;
  if found then
    new.case_number := r.case_number; new.asset := r.asset_number; new.client_code := r.client_code;
    new.result := 'ok'; new.reason := null; return new;
  end if;
  -- Magnum: RouteIQ preparation (asset name AST-..., barcode or local code)
  select w.case_number, w.selected_asset_name into r
    from public.routing_warehouse_preparation w
   where w.route_id = new.route_id
     and v_code in (upper(coalesce(w.selected_asset_name, '')), upper(coalesce(w.selected_bar_code, '')), upper(coalesce(w.selected_local_code, '')))
   order by (w.case_number = new.case_number) desc nulls last limit 1;
  if found then
    new.case_number := r.case_number; new.asset := coalesce(r.selected_asset_name, new.scanned_code); new.client_code := 'MAGNUM';
    new.result := 'ok'; new.reason := null; return new;
  end if;
  -- 088: a case set to load_store (or store_only) with no pick yet: the load scan is the pick
  for c in
    select x.case_number from public.coolerco_scan_flow_for_routes(array[new.route_id]) x
      join public.routing_route_stops s on s.route_id = x.route_id and s.case_number = x.case_number
     where x.level in ('load_store', 'store_only') and s.case_type in ('Deliver an Asset', 'Replacement of Asset')
       and not public.coolerco_scan_flow_has_pick(x.case_number, new.route_id)
       and not exists (select 1 from public.coolerco_asset_movements lm where lm.case_number = x.case_number and lm.movement = 'load' and not coalesce(lm.reversed, false))
     group by x.case_number
     order by (x.case_number = new.case_number) desc nulls last, min(s.stop_sequence)
  loop
    m := public.coolerco_scan_flow_match(new.route_id, c.case_number, v_code, true);
    if (m ->> 'ok')::boolean then
      new.case_number := c.case_number; new.asset := m ->> 'asset'; new.client_code := m ->> 'client';
      new.result := 'ok'; new.reason := 'load_as_pick';
      new.flow_note := nullif(array_to_string(array(select jsonb_array_elements_text(coalesce(m -> 'problems', '[]'::jsonb))), ','), '');
      return new;
    end if;
    v_first := coalesce(v_first, m);
  end loop;
  new.result := 'wrong';
  if v_first is not null and v_first ->> 'reason' <> 'asset_not_found' then
    new.reason := coalesce(new.reason, 'not_picked_for_route');
    new.flow_note := 'load_as_pick refused: ' || (v_first ->> 'reason') || coalesce(' (' || (v_first ->> 'asset') || ')', '');
  else
    new.reason := coalesce(new.reason, 'not_picked_for_route');
  end if;
  return new;
exception when others then
  new.result := 'wrong'; new.reason := 'check_failed: ' || left(sqlerrm, 120); return new; -- never block the phone's row
end $$;

create or replace function public.coolerco_trg_load_scan_post()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_mv uuid; v_case_type text; v_wh text; v_bar text; m jsonb;
begin
  if new.result <> 'ok' or new.asset is null or new.case_number is null then return null; end if;
  if exists (select 1 from public.coolerco_asset_movements m where m.case_number = new.case_number and m.asset = new.asset
              and m.movement = 'load' and not m.reversed) then return null; end if; -- loaded before: once only
  -- 088: load_as_pick - make the pick first (ASSET PICKED for COM, RouteIQ preparation when the switch is on)
  if new.reason = 'load_as_pick' then
    m := public.coolerco_scan_flow_match(new.route_id, new.case_number, new.asset, false);
    if (m ->> 'ok')::boolean then
      m := m || jsonb_build_object('problems', coalesce(to_jsonb(string_to_array(new.flow_note, ',')), '[]'::jsonb));
      perform public.coolerco_scan_flow_make_pick(new.route_id, new.case_number, m, new.how, 'load_as_pick',
                                                  coalesce(new.driver_username, 'Field app'), new.scanned_at);
    end if;
  end if;
  select case_type, warehouse_code into v_case_type, v_wh from public.coolerco_cases where case_number = new.case_number;
  if v_case_type is null then select case_type, warehouse_workshop into v_case_type, v_wh from public.cases where case_number = new.case_number limit 1; end if;
  if new.client_code = 'MAGNUM' then select bar_code into v_bar from public.assets_live where name = new.asset limit 1; end if;
  insert into public.coolerco_asset_movements (asset, bar_code, movement, movement_code, warehouse, route_id, case_number, case_type, client_code, asset_role,
         to_kind, to_code, status_after, how, expected, source, source_id, by_user, by_label, at, details)
  values (new.asset, coalesce(v_bar, new.scanned_code), 'load', 'CC-LOAD', v_wh, new.route_id, new.case_number, v_case_type, new.client_code, 'delivered',
          'Vehicle', new.route_id::text, 'Loaded on truck', coalesce(new.how, 'camera'), false, 'field_load', new.id, new.created_by,
          coalesce(new.driver_username, 'Field app'), new.scanned_at,
          jsonb_build_object('latitude', new.latitude, 'longitude', new.longitude, 'scanned', new.scanned_code)
            || case when new.reason = 'load_as_pick' then jsonb_build_object('flow', 'load_as_pick') else '{}'::jsonb end)
  on conflict do nothing
  returning id into v_mv;
  if v_mv is not null then update public.coolerco_field_load_scans set movement_id = v_mv where id = new.id; end if;
  -- register cooler (Tiger / Demo): on the truck -> truck bay (runs after 058's register trigger, so it wins)
  if new.client_code <> 'MAGNUM' then
    update public.coolerco_assets set location_type = 'Vehicle', status = 'Loaded on truck', has_label = true,
           updated_at = now(), updated_by = coalesce(new.driver_username, 'Field app')
     where client_code = new.client_code and asset_number = new.asset;
  elsif coalesce((select (value #>> '{}')::boolean from public.coolerco_settings where key = 'pick_writes_routing'), false) then
    -- Magnum on TEST/UAT: tick "Packed" in RouteIQ's preparation (same switch as picking, script 024)
    update public.routing_warehouse_preparation set packed = true, packed_at = coalesce(packed_at, new.scanned_at), updated_at = now()
     where route_id = new.route_id and case_number = new.case_number and not coalesce(packed, false);
  end if;
  return null;
exception when others then
  begin insert into public.coolerco_engine_log (case_number, event, source, result)
        values (new.case_number, 'loaded', 'field_load', jsonb_build_object('error', sqlerrm, 'asset', new.asset)); exception when others then null; end;
  return null;
end $$;

-- 4. store scan makes the pick ------------------------------------------
create or replace function public.coolerco_trg_job_card_flow_pick()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_type text; v_level text; m jsonb;
begin
  begin
    if new.delivered_barcode is null or new.case_number is null then return null; end if;
    v_type := coalesce(new.case_type, (select case_type from public.coolerco_cases where case_number = new.case_number),
                       (select case_type from public.cases where case_number = new.case_number limit 1));
    if v_type not in ('Deliver an Asset', 'Replacement of Asset') then return null; end if;
    v_level := public.coolerco_scan_flow_for_case(new.case_number, new.route_id);
    if v_level not in ('load_store', 'store_only') then return null; end if;
    if public.coolerco_scan_flow_has_pick(new.case_number, new.route_id) then return null; end if;
    m := public.coolerco_scan_flow_match(new.route_id, new.case_number, new.delivered_barcode, false);
    if not coalesce((m ->> 'ok')::boolean, false) then
      insert into public.coolerco_engine_log (case_number, event, source, result) values (new.case_number, 'picked', 'store_scan', m);
      return null;
    end if;
    perform public.coolerco_scan_flow_make_pick(new.route_id, new.case_number, m, 'scanner', 'store_scan',
                                                coalesce(new.driver_username, 'Field app'), coalesce(new.completed_at, new.created_at));
  exception when others then
    insert into public.coolerco_engine_log (case_number, event, source, result) values (new.case_number, 'picked', 'store_scan', jsonb_build_object('error', sqlerrm));
  end;
  return null;
end $$;

drop trigger if exists coolerco_job_card_flow_pick on public.coolerco_field_job_cards;
-- name sorts before coolerco_job_card_queue_pdf and coolerco_job_card_rules, so the pick queues before SERVICE COMPLETE
create trigger coolerco_job_card_flow_pick after insert on public.coolerco_field_job_cards
  for each row execute function public.coolerco_trg_job_card_flow_pick();

-- 5. load count and day-end check (store_only) --------------------------
create table if not exists public.coolerco_route_load_counts (
  route_id uuid not null,
  product_base text not null,
  kind text not null check (kind in ('loaded', 'returned')),
  qty integer not null check (qty >= 0),
  counted_by uuid default auth.uid(),
  by_label text,
  counted_at timestamptz not null default now(),
  primary key (route_id, product_base, kind)
);
alter table public.coolerco_route_load_counts enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coolerco_route_load_counts' and policyname = 'coolerco_route_load_counts_read') then
    create policy coolerco_route_load_counts_read on public.coolerco_route_load_counts for select to authenticated using (true);
  end if;
end $$;
revoke all on public.coolerco_route_load_counts from anon;

-- p_qty null removes the count
create or replace function public.coolerco_route_load_count_set(p_route uuid, p_base text, p_kind text, p_qty integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_by text := coalesce(auth.jwt() ->> 'email', 'user'); v_packed int := 0;
begin
  if auth.uid() is null then return jsonb_build_object('error', 'sign_in'); end if;
  if not (public.coolerco_can_pick() or public.coolerco_is_planner()) then return jsonb_build_object('error', 'not_allowed'); end if;
  if p_kind not in ('loaded', 'returned') or nullif(trim(coalesce(p_base, '')), '') is null then return jsonb_build_object('error', 'bad_input'); end if;
  if p_qty is null then
    delete from public.coolerco_route_load_counts where route_id = p_route and product_base = trim(p_base) and kind = p_kind;
  else
    insert into public.coolerco_route_load_counts (route_id, product_base, kind, qty, counted_by, by_label, counted_at)
    values (p_route, trim(p_base), p_kind, greatest(p_qty, 0), auth.uid(), v_by, now())
    on conflict (route_id, product_base, kind) do update set qty = excluded.qty, counted_by = excluded.counted_by, by_label = excluded.by_label, counted_at = now();
  end if;
  -- TEST / UAT: a load count ticks RouteIQ "Packed" for that many store_only Magnum cases of this model
  if p_kind = 'loaded' and coalesce(p_qty, 0) > 0 and public.coolerco_pick_writes_on() then
    with c as (
      select l.case_number, row_number() over (order by l.stop_sequence) rn
        from public.coolerco_pick_lines(current_date - 400, current_date + 400, null, p_route) l
       where l.req_base = trim(p_base) and public.coolerco_scan_flow_client(l.case_number) = 'MAGNUM'
         and public.coolerco_scan_flow_for_case(l.case_number, p_route) = 'store_only'
    ), up as (
      insert into public.routing_warehouse_preparation as w (route_id, case_number, packed, packed_at, updated_at)
      select p_route, c.case_number, true, now(), now() from c where c.rn <= p_qty
      on conflict (route_id, case_number) do update set packed = true, packed_at = coalesce(w.packed_at, now()), updated_at = now()
        where not coalesce(w.packed, false)
      returning 1
    ) select count(*) into v_packed from up;
  end if;
  return jsonb_build_object('ok', true, 'packed', v_packed);
end $$;

-- per requested model on the route: wanted (cases), loaded (count), delivered (store scans),
-- returned (count), gap = loaded - delivered - returned; plus store scans of another model.
create or replace function public.coolerco_route_load_check(p_route uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_lines jsonb; v_mis jsonb;
begin
  with l as (
    select l.case_number, coalesce(l.req_base, '(no model asked)') base, l.req_family,
           public.coolerco_scan_flow_for_case(l.case_number, p_route) level
      from public.coolerco_pick_lines(current_date - 400, current_date + 400, null, p_route) l
  ), j as (
    select distinct on (jc.case_number) jc.case_number, jc.delivered_barcode, jc.outcome
      from public.coolerco_field_job_cards jc where jc.route_id = p_route and jc.case_number in (select case_number from l)
     order by jc.case_number, jc.created_at desc
  ), b as (
    select base from l union select product_base from public.coolerco_route_load_counts where route_id = p_route
  ), t as (
    select b.base,
           (select count(*) from l where l.base = b.base) wanted,
           (select count(*) from l where l.base = b.base and l.level = 'store_only') store_only,
           (select qty from public.coolerco_route_load_counts n where n.route_id = p_route and n.product_base = b.base and n.kind = 'loaded') loaded,
           (select count(*) from l join j on j.case_number = l.case_number where l.base = b.base and j.delivered_barcode is not null) delivered,
           (select qty from public.coolerco_route_load_counts n where n.route_id = p_route and n.product_base = b.base and n.kind = 'returned') returned
      from b
  )
  select coalesce(jsonb_agg(jsonb_build_object('base', t.base, 'wanted', t.wanted, 'store_only', t.store_only, 'loaded', t.loaded,
           'delivered', t.delivered, 'returned', t.returned,
           'gap', case when t.loaded is null then null else t.loaded - t.delivered - coalesce(t.returned, 0) end) order by t.base), '[]'::jsonb)
    into v_lines from t;
  with l as (
    select l.case_number, l.req_base, l.req_family from public.coolerco_pick_lines(current_date - 400, current_date + 400, null, p_route) l
  ), j as (
    select distinct on (jc.case_number) jc.case_number, jc.delivered_barcode
      from public.coolerco_field_job_cards jc where jc.route_id = p_route and jc.delivered_barcode is not null
     order by jc.case_number, jc.created_at desc
  )
  select coalesce(jsonb_agg(x.chk || jsonb_build_object('case', x.case_number)), '[]'::jsonb) into v_mis
    from (select j.case_number, public.coolerco_scan_flow_model_check(j.case_number, j.delivered_barcode) chk
            from j join l on l.case_number = j.case_number) x
   where (x.chk ->> 'ok') = 'false';
  return jsonb_build_object('route', p_route, 'lines', v_lines, 'mismatches', v_mis,
                            'can_edit', public.coolerco_can_pick() or public.coolerco_is_planner());
end $$;

-- 6. model check at the store --------------------------------------------
-- {ok: true/false/null (null = no model asked or cooler not found), found, asset, model, requested}
create or replace function public.coolerco_scan_flow_model_check(p_case text, p_code text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_code text := upper(trim(coalesce(p_code, ''))); v_client text := public.coolerco_scan_flow_client(p_case);
        v_req text; v_fam uuid; a record; v_afam uuid; v_desc text; s public.coolerco_assets;
begin
  if public.coolerco_is_self_managed(v_client) then
    select requested_product_base into v_req from public.coolerco_cases where case_number = p_case;
    select * into s from public.coolerco_assets where client_code = v_client and (upper(asset_number) = v_code or upper(coalesce(serial_number, '')) = v_code) limit 1;
    if not found then return jsonb_build_object('ok', null, 'found', false, 'requested', v_req); end if;
    select coalesce(display_name, description) into v_desc from public.coolerco_asset_models where client_code = v_client and model_code = s.model_code;
    return jsonb_build_object('ok', case when v_req is null then null else public.coolerco_model_matches(v_client, s.model_code, v_req) end,
                              'found', true, 'asset', s.asset_number, 'model', coalesce(v_desc, s.model_code), 'requested', v_req);
  end if;
  select coalesce((select c.requested_product_base from public.cases c where c.case_number = p_case limit 1),
                  (select k.requested_product_base from public.coolerco_cases k where k.case_number = p_case)) into v_req;
  select x.name, x.product_base into a from public.coolerco_pick_assets x
   where x.is_uat = (p_case like 'UAT-%') and v_code in (upper(x.name), upper(coalesce(x.bar_code, '')), upper(coalesce(x.local_code, ''))) limit 1;
  if not found then return jsonb_build_object('ok', null, 'found', false, 'requested', v_req); end if;
  if v_req is null then return jsonb_build_object('ok', null, 'found', true, 'asset', a.name, 'model', a.product_base, 'requested', null); end if;
  select family_id into v_fam from public.coolerco_product_base_family where product_base = v_req;
  select family_id into v_afam from public.coolerco_product_base_family where product_base = a.product_base;
  return jsonb_build_object('ok', case when a.product_base = v_req then true when v_fam is null then null else v_afam is not distinct from v_fam end,
                            'found', true, 'asset', a.name, 'model', a.product_base, 'requested', v_req);
end $$;

-- grants -----------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.coolerco_scan_flow_client(text)', 'public.coolerco_scan_flow_level(text, text)', 'public.coolerco_scan_flow_for_case(text, uuid)',
    'public.coolerco_scan_flow_for_routes(uuid[])', 'public.coolerco_scan_flows()', 'public.coolerco_scan_flow_set(text, text, text)',
    'public.coolerco_route_load_count_set(uuid, text, text, integer)', 'public.coolerco_route_load_check(uuid)',
    'public.coolerco_scan_flow_model_check(text, text)'] loop
    execute 'revoke all on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
  foreach f in array array['public.coolerco_scan_flow_has_pick(text, uuid)', 'public.coolerco_scan_flow_match(uuid, text, text, boolean)'] loop
    execute 'revoke all on function ' || f || ' from public, anon, authenticated';
  end loop;
end $$;

select 'coolerco_088 done' as result,
       (select count(*) from public.coolerco_fn_backup where script = '088') as backed_up,
       (select count(*) from public.coolerco_scan_flow) as flow_rows;
