-- 066 End-to-end for self-managed clients (Demo / Tiger), Wanda 30 Nov:
--  1. Bay of a register cooler from its status + the bay board (Receiving / Repair / Ready to work / Loading / On the truck / At stores)
--  2. A collected cooler (Removal, or the old cooler of a Replacement) is ON THE TRUCK until it is scanned in at the warehouse:
--     job card / office close -> "In transit to warehouse" + Expected back (reason 'collected') -> receiving scan ->
--     Repair bay when a repair case is open for it (Repair at Workshop follow-up), else Receiving.
--  3. Check a cooler: bay, open case, free to pick or not (why).
--  4. Test routes of CoolerCo cases are visible to Demo / Tiger users (049's Magnum guard kept for everything else).
-- Add-only (049's guard on 3 routing tables is replaced by the same guard + the test-route exception).
-- Demo data (extra coolers + demo driver/technician slots) is in 066b_TEST_demo_e2e_data.sql (TEST only).
-- Rollback: coolerco_066_rollback.sql. Plain ASCII.

-- 1. bay of a register cooler ------------------------------------------------------------------------------------
create or replace function public.coolerco_register_bay(p_status text, p_location_type text)
returns text language sql immutable as $$
  select case
    when p_location_type = 'Outlet' then 'store'
    when p_location_type = 'Vehicle' or p_status ilike '%transit%' or p_status ilike '%loaded%' then 'truck'
    when p_status ilike 'picked%' then 'loading'
    when p_status ilike '%scrap%' then 'scrap'
    when p_status ilike '%brand%' then 'branding'
    when p_status ilike '%repair%' then 'repair'
    when p_status ilike '%ready to work%' then 'rtw'
    else 'receiving' end
$$;

create or replace function public.coolerco_register_bay_board(p_client text default null, p_warehouse text default null)
returns table (client_code text, asset_number text, serial_number text, model_code text, model text, condition text, branding text,
               status text, location_type text, location_code text, location_name text, warehouse_code text, bay text, has_label boolean,
               open_case text, open_case_type text, picked_for text)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.client_code, a.asset_number, a.serial_number, a.model_code, coalesce(m.display_name, m.description, a.model_code), a.condition, a.branding,
         a.status, a.location_type, a.location_code, o.name, a.warehouse_code,
         public.coolerco_register_bay(a.status, a.location_type), a.has_label,
         oc.case_number, oc.case_type, pk.case_number
    from public.coolerco_assets a
    left join public.coolerco_asset_models m on m.client_code = a.client_code and m.model_code = a.model_code
    left join public.coolerco_outlets o on a.location_type = 'Outlet' and o.client_code = a.client_code and o.outlet_code = a.location_code
    left join lateral (select k.case_number, k.case_type from public.coolerco_cases k
                        where k.client_code = a.client_code and not public.coolerco_case_is_closed(k.status_reason)
                          and a.asset_number in (k.asset_delivered, k.asset_removed, k.asset_repaired)
                        order by k.created_on desc limit 1) oc on true
    left join lateral (select x.case_number from public.coolerco_client_picks x
                        where x.client_code = a.client_code and x.asset_number = a.asset_number and x.released_at is null limit 1) pk on true
   where auth.uid() is not null
     and (p_client is null or a.client_code = p_client)
     and (p_warehouse is null or a.warehouse_code = p_warehouse)
     and public.coolerco_can_see(a.client_code, a.warehouse_code)
   order by a.asset_number
$$;
revoke all on function public.coolerco_register_bay_board(text, text) from public, anon;
grant execute on function public.coolerco_register_bay_board(text, text) to authenticated;

-- 3. check a cooler (any scan): where is it, is it free for a case? -------------------------------------------------------
create or replace function public.coolerco_register_check(p_code text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.coolerco_assets; v_bay text; v_case record; v_pick text; v_free boolean; v_why text;
begin
  if auth.uid() is null then return jsonb_build_object('found', false, 'reason', 'sign_in'); end if;
  select * into a from public.coolerco_assets x
   where upper(trim(p_code)) in (upper(x.asset_number), upper(coalesce(x.serial_number, '')))
     and public.coolerco_can_see(x.client_code, x.warehouse_code) limit 1;
  if not found then return jsonb_build_object('found', false, 'reason', 'not_found', 'code', p_code); end if;
  v_bay := public.coolerco_register_bay(a.status, a.location_type);
  select k.case_number, k.case_type, k.status_reason into v_case from public.coolerco_cases k
   where k.client_code = a.client_code and not public.coolerco_case_is_closed(k.status_reason)
     and a.asset_number in (k.asset_delivered, k.asset_removed, k.asset_repaired) order by k.created_on desc limit 1;
  select x.case_number into v_pick from public.coolerco_client_picks x where x.client_code = a.client_code and x.asset_number = a.asset_number and x.released_at is null limit 1;
  v_free := v_bay = 'rtw' and v_pick is null and v_case.case_number is null;
  v_why := case when v_free then null
                when v_pick is not null then 'Already picked for ' || v_pick
                when v_bay = 'repair' then 'In the repair bay - not available until the repair is closed'
                when v_bay = 'receiving' then 'In receiving - not checked yet, not available'
                when v_bay = 'store' then 'Standing at a store'
                when v_bay = 'truck' then 'On the truck, on its way back'
                when v_bay in ('scrap', 'branding') then 'In the ' || v_bay || ' bay - not available'
                when v_case.case_number is not null then 'On open case ' || v_case.case_number
                else 'Not ready to work' end;
  return jsonb_build_object('found', true, 'client_code', a.client_code, 'asset_number', a.asset_number, 'serial_number', a.serial_number,
    'model_code', a.model_code, 'condition', a.condition, 'status', a.status, 'location_type', a.location_type, 'location_code', a.location_code,
    'warehouse_code', a.warehouse_code, 'bay', v_bay, 'has_label', a.has_label, 'open_case', v_case.case_number, 'open_case_type', v_case.case_type,
    'picked_for', v_pick, 'free', v_free, 'why', v_why);
end $$;
revoke all on function public.coolerco_register_check(text) from public, anon;
grant execute on function public.coolerco_register_check(text) to authenticated;

-- 2a. a cooler collected at a store rides on the truck until it is scanned in -----------------------------------------
-- Runs after 058's coolerco_register_move_after (trigger names fire in alphabetical order).
create or replace function public.coolerco_trg_register_collected()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.coolerco_assets; k public.coolerco_cases; v_hours numeric; v_target text;
begin
  if new.client_code is null or new.client_code = 'MAGNUM' or coalesce(new.source, '') in ('client_picking', 'register_receive')
     or new.movement in ('reverse', 'return', 'unpick', 'receive', 'status')
     or coalesce(new.from_kind, '') <> 'Location' or lower(coalesce(new.to_kind, '')) not in ('warehouse', 'workshop', 'vehicle') then
    return null;
  end if;
  select * into a from public.coolerco_assets where client_code = new.client_code and asset_number = new.asset;
  if not found then return null; end if;
  v_target := a.status;                       -- what 058 set (e.g. "In warehouse, awaiting repair") = the status after receiving
  update public.coolerco_assets set location_type = 'Vehicle', status = 'In transit to warehouse', has_label = coalesce(has_label, false),
         notes = trim(coalesce(notes, '') || ' [after receiving: ' || coalesce(v_target, '?') || ']'), updated_at = now(), updated_by = 'CoolerCo rules'
   where id = a.id;
  select * into k from public.coolerco_cases where case_number = new.case_number;
  v_hours := coalesce((select (value #>> '{}')::numeric from public.coolerco_settings where key = 'return_scan_hours'), 8);
  insert into public.coolerco_expected_returns (case_number, case_type, client_code, warehouse_code, warehouse, asset, bar_code, route_id, reason, expected_by)
  values (new.case_number, coalesce(new.case_type, k.case_type), new.client_code, a.warehouse_code, a.warehouse_code, a.asset_number, a.asset_number,
          new.route_id, 'collected', public.coolerco_add_working_hours(now(), v_hours))
  on conflict (case_number, asset) where status in ('open', 'wrong_asset') do nothing;
  return null;
exception when others then
  begin insert into public.coolerco_engine_log (case_number, event, source, result) values (new.case_number, 'register_collected', new.source, jsonb_build_object('error', sqlerrm, 'asset', new.asset)); exception when others then null; end;
  return null;
end $$;
drop trigger if exists coolerco_register_move_zcollected on public.coolerco_asset_movements;
create trigger coolerco_register_move_zcollected after insert on public.coolerco_asset_movements
  for each row execute function public.coolerco_trg_register_collected();

-- 2b. receiving scan for register coolers (movement type CC-RECEIVE)
insert into public.coolerco_movement_types (code, name, from_kind, to_kind, status_after, physical, source, active)
select 'CC-RECEIVE', 'Received at the warehouse (scan)', 'Vehicle', 'Warehouse', null, true, 'CoolerCo', true
 where not exists (select 1 from public.coolerco_movement_types where code = 'CC-RECEIVE');
 ---------------------------------------------------------------------------------
create or replace function public.coolerco_register_receive(p_code text, p_warehouse text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.coolerco_assets; e public.coolerco_expected_returns; v_status text; v_by text; v_was text; v_wh text; v_repair text;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'sign_in'); end if;
  select * into a from public.coolerco_assets x
   where upper(trim(p_code)) in (upper(x.asset_number), upper(coalesce(x.serial_number, ''))) limit 1;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found', 'code', p_code); end if;
  if not public.coolerco_can_see(a.client_code, a.warehouse_code) then return jsonb_build_object('ok', false, 'reason', 'not_allowed'); end if;
  v_by := coalesce((select email from auth.users where id = auth.uid()), 'receiving');
  v_wh := coalesce(nullif(p_warehouse, ''), a.warehouse_code);
  v_was := a.status;

  select * into e from public.coolerco_expected_returns
   where client_code = a.client_code and asset = a.asset_number and status = 'open' order by created_at limit 1;
  -- a loaded cooler that did not go out (064) keeps its own receive
  if found and coalesce(e.reason, '') <> 'collected' then
    return public.coolerco_expected_return_receive(p_code, v_wh, e.id, 'receiving') || jsonb_build_object('ok', true, 'kind', 'not_done_return');
  end if;

  if a.location_type = 'Warehouse' and e.id is null then
    return jsonb_build_object('ok', true, 'kind', 'already_in', 'asset_number', a.asset_number, 'status', a.status,
                              'bay', public.coolerco_register_bay(a.status, a.location_type), 'message', 'Already in the warehouse');
  end if;

  select k.case_number into v_repair from public.coolerco_cases k
   where k.client_code = a.client_code and k.case_type ilike 'Repair at Workshop%' and k.asset_repaired = a.asset_number
     and not public.coolerco_case_is_closed(k.status_reason) order by k.created_on desc limit 1;
  v_status := case when v_repair is not null then 'In warehouse, awaiting repair' else 'In warehouse, to audit' end;

  insert into public.coolerco_asset_movements (client_id, asset, bar_code, movement, warehouse, case_number, how, by_user, by_label, client_code,
         case_type, movement_code, asset_role, from_kind, from_code, to_kind, to_code, status_before, status_after, source)
  values (gen_random_uuid(), a.asset_number, a.asset_number, 'receive', v_wh, coalesce(e.case_number, v_repair), 'scanner', auth.uid(), v_by, a.client_code,
          e.case_type, 'CC-RECEIVE', 'removed', coalesce(a.location_type, 'Vehicle'), a.location_code, 'Warehouse', v_wh, v_was, v_status, 'register_receive');
  update public.coolerco_assets set location_type = 'Warehouse', location_code = v_wh, warehouse_code = coalesce(warehouse_code, v_wh), status = v_status,
         notes = nullif(trim(regexp_replace(coalesce(notes, ''), '\s*\[after receiving: [^]]*\]', '', 'g')), ''), updated_at = now(), updated_by = v_by
   where id = a.id;
  if e.id is not null then
    update public.coolerco_expected_returns set status = 'received', received_at = now(), received_by = v_by, received_scan = p_code, received_source = 'receiving'
     where id = e.id;
  end if;
  return jsonb_build_object('ok', true, 'kind', case when e.id is not null then 'expected' else 'unexpected' end,
    'asset_number', a.asset_number, 'status', v_status, 'bay', public.coolerco_register_bay(v_status, 'Warehouse'),
    'repair_case', v_repair, 'from_case', e.case_number,
    'message', case when v_repair is not null then 'Received - goes to the repair bay for ' || v_repair
                    when e.id is not null then 'Received - to audit'
                    else 'Received (not expected) - to audit' end);
end $$;
revoke all on function public.coolerco_register_receive(text, text) from public, anon;
grant execute on function public.coolerco_register_receive(text, text) to authenticated;

-- 4. test routes of CoolerCo cases visible to Demo / Tiger users -------------------------------------------------------------
create or replace function public.coolerco_route_open_to_me(p_route uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.coolerco_test_routes t where t.route_id = p_route)
     and not exists (select 1 from public.routing_route_stops s join public.cases c on c.case_number = s.case_number where s.route_id = p_route)
$$;
grant execute on function public.coolerco_route_open_to_me(uuid) to authenticated;

do $$
declare t text; c text;
begin
  foreach t in array array['routing_routes', 'routing_route_versions', 'routing_route_stops'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    c := case t when 'routing_routes' then 'id' else 'route_id' end;
    execute format('drop policy if exists coolerco_magnum_guard on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_read on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_ins on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_upd on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_del on public.%I', t);
    execute format('create policy coolerco_magnum_guard_read on public.%I as restrictive for select to authenticated using ((select not public.coolerco_magnum_blocked()) or public.coolerco_route_open_to_me(%I))', t, c);
    execute format('create policy coolerco_magnum_guard_ins on public.%I as restrictive for insert to authenticated with check ((select not public.coolerco_magnum_blocked()))', t);
    execute format('create policy coolerco_magnum_guard_upd on public.%I as restrictive for update to authenticated using ((select not public.coolerco_magnum_blocked())) with check ((select not public.coolerco_magnum_blocked()))', t);
    execute format('create policy coolerco_magnum_guard_del on public.%I as restrictive for delete to authenticated using ((select not public.coolerco_magnum_blocked()))', t);
  end loop;
end $$;
