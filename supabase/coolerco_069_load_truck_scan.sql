-- CoolerCo-Ops 069 - Load truck: the driver scans every picked cooler onto the truck (Field app, My trip).
-- Wanda 1 Dec 2026: "where do the drivers scan the loading of an asset?" -> build it.
-- Additive only (new coolerco_ table + functions + triggers). Safe to run twice. Rollback: coolerco_069_rollback.sql
--
-- How it works
--   * The phone checks the scan against the coolers picked for the driver's route (works without signal) and queues
--     one row in coolerco_field_load_scans (id made on the phone -> sending twice is harmless).
--   * BEFORE INSERT re-checks on the server: is this cooler the one picked for a Deliver / Replacement on that route?
--       Tiger / Demo (CoolerCo register): coolerco_client_picks (active pick for the case)
--       Magnum (COM): RouteIQ preparation (routing_warehouse_preparation.selected_asset_name / selected_bar_code)
--     -> result 'ok' (case + asset filled in) or 'wrong' (kept for the supervisor, nothing moves).
--   * AFTER INSERT ('ok' only): movement 'load' / CC-LOAD in the movement history (once per case + cooler);
--     register cooler -> on the truck (location Vehicle, status "Loaded on truck") = truck bay on the Bay board;
--     Magnum: RouteIQ preparation "Packed" ticked, only where pick_writes_routing is on (TEST/UAT, as picking 024).
--   * Never blocks the insert: errors go to coolerco_engine_log.
--   * 067's coolerco_cooler_on_truck already counts a 'load' movement -> a cancel after loading waits for the scan back.

create table if not exists public.coolerco_field_load_scans (
  id uuid primary key,                         -- made on the phone
  route_id uuid not null,
  case_number text,                            -- the stop the phone matched (server re-checks)
  stop_id uuid,
  scanned_code text not null,                  -- what the camera / hand scanner read
  asset text,                                  -- cooler number after the server check
  client_code text,
  result text not null default 'ok' check (result in ('ok', 'wrong')),
  reason text,                                 -- why 'wrong' (not_picked_for_route, ...)
  how text default 'camera' check (how in ('camera', 'scanner', 'typed')),
  latitude double precision, longitude double precision, accuracy_m double precision,
  scanned_at timestamptz not null default now(),
  driver_username text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  movement_id uuid
);
create index if not exists coolerco_field_load_scans_route on public.coolerco_field_load_scans (route_id, scanned_at);
create index if not exists coolerco_field_load_scans_case on public.coolerco_field_load_scans (case_number);

alter table public.coolerco_field_load_scans enable row level security;
drop policy if exists coolerco_load_scans_insert on public.coolerco_field_load_scans;
create policy coolerco_load_scans_insert on public.coolerco_field_load_scans for insert to authenticated
  with check (created_by = auth.uid());
drop policy if exists coolerco_load_scans_read on public.coolerco_field_load_scans;
create policy coolerco_load_scans_read on public.coolerco_field_load_scans for select to authenticated
  using (created_by = auth.uid() or public.coolerco_is_planner() or public.coolerco_can_pick()
         or (client_code is not null and client_code <> 'MAGNUM' and public.coolerco_can_see(client_code, null)));
revoke all on public.coolerco_field_load_scans from anon;
grant select, insert on public.coolerco_field_load_scans to authenticated;

-- movement type CC-LOAD ("Loaded on the truck") already exists since 038

-- server check: which picked cooler on this route does the scan belong to?
create or replace function public.coolerco_trg_load_scan_check()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_code text := upper(trim(coalesce(new.scanned_code, ''))); r record;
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
  new.result := 'wrong'; new.reason := coalesce(new.reason, 'not_picked_for_route');
  return new;
exception when others then
  new.result := 'wrong'; new.reason := 'check_failed: ' || left(sqlerrm, 120); return new; -- never block the phone's row
end $$;

-- 'ok' scan -> load movement (+ register cooler on the truck, + RouteIQ Packed for Magnum on TEST/UAT)
create or replace function public.coolerco_trg_load_scan_post()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_mv uuid; v_case_type text; v_wh text; v_bar text; a public.coolerco_assets;
begin
  if new.result <> 'ok' or new.asset is null or new.case_number is null then return null; end if;
  if exists (select 1 from public.coolerco_asset_movements m where m.case_number = new.case_number and m.asset = new.asset
              and m.movement = 'load' and not m.reversed) then return null; end if; -- loaded before: once only
  select case_type, warehouse_code into v_case_type, v_wh from public.coolerco_cases where case_number = new.case_number;
  if v_case_type is null then select case_type, warehouse_workshop into v_case_type, v_wh from public.cases where case_number = new.case_number limit 1; end if;
  if new.client_code = 'MAGNUM' then select bar_code into v_bar from public.assets_live where name = new.asset limit 1; end if;
  insert into public.coolerco_asset_movements (asset, bar_code, movement, movement_code, warehouse, route_id, case_number, case_type, client_code, asset_role,
         to_kind, to_code, status_after, how, expected, source, source_id, by_user, by_label, at, details)
  values (new.asset, coalesce(v_bar, new.scanned_code), 'load', 'CC-LOAD', v_wh, new.route_id, new.case_number, v_case_type, new.client_code, 'delivered',
          'Vehicle', new.route_id::text, 'Loaded on truck', coalesce(new.how, 'camera'), false, 'field_load', new.id, new.created_by,
          coalesce(new.driver_username, 'Field app'), new.scanned_at,
          jsonb_build_object('latitude', new.latitude, 'longitude', new.longitude, 'scanned', new.scanned_code))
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

drop trigger if exists coolerco_load_scan_check on public.coolerco_field_load_scans;
create trigger coolerco_load_scan_check before insert on public.coolerco_field_load_scans
  for each row execute function public.coolerco_trg_load_scan_check();
drop trigger if exists coolerco_load_scan_post on public.coolerco_field_load_scans;
create trigger coolerco_load_scan_post after insert on public.coolerco_field_load_scans
  for each row execute function public.coolerco_trg_load_scan_post();

-- What is loaded on these routes (phone + supervisor): one row per case with the last good scan, plus wrong scans
create or replace function public.coolerco_route_loads(p_routes uuid[])
returns table (route_id uuid, case_number text, asset text, result text, reason text, scanned_code text, scanned_at timestamptz, driver_username text, id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.route_id, s.case_number, s.asset, s.result, s.reason, s.scanned_code, s.scanned_at, s.driver_username, s.id
    from public.coolerco_field_load_scans s
   where s.route_id = any(p_routes) and auth.uid() is not null
     and (s.created_by = auth.uid() or public.coolerco_is_planner() or public.coolerco_can_pick()
          or (s.client_code is not null and s.client_code <> 'MAGNUM' and public.coolerco_can_see(s.client_code, null))
          or exists (select 1 from public.coolerco_field_load_scans o where o.route_id = s.route_id and o.created_by = auth.uid()))
     and (s.result = 'wrong' or s.id = (select s2.id from public.coolerco_field_load_scans s2
                                         where s2.case_number = s.case_number and s2.route_id = s.route_id and s2.result = 'ok'
                                         order by s2.scanned_at desc limit 1))
   order by s.scanned_at
$$;
revoke all on function public.coolerco_route_loads(uuid[]) from public, anon;
grant execute on function public.coolerco_route_loads(uuid[]) to authenticated;

select 'ok 069 load truck' as result,
       to_regclass('public.coolerco_field_load_scans') is not null as table_ok,
       (select count(*) from pg_trigger where tgname in ('coolerco_load_scan_check', 'coolerco_load_scan_post')) as triggers;
