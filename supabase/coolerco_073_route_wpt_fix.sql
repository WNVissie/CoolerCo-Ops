-- =====================================================================
-- CoolerCo-Ops script 073 - route finalised -> WPT + routing line: fixes
-- (COM UAT test day 3 Dec 2026, Findings 7 + 8)
--
-- 1. coolerco_route_auto_wpt (063) is one trigger on routing_routes,
--    routing_route_stops and coolerco_test_routes. It read new.status /
--    new.id directly, which two of those tables do not have, so it failed
--    and queued nothing. Now it reads the row as json (works on all three).
-- 2. "Portal User Router To" / routed_to = the slot's COM portal user
--    (e.g. DEMOGTD1 -> RTMAPED1), falling back to the RouteIQ name, so real
--    routes stay the same (RTMAGTD2 ...). New helper coolerco_com_routed_user.
-- 3. coolerco_com_wpt_for_route: "already queued?" check now uses the COM
--    case number (UAT-CAS-... cases queue under CAS-...).
-- 4. coolerco_com_route_updates (Route in COM): on TEST only test routes.
-- 5. Re-queues today's test routes (WPT + routing line).
-- Old definitions saved in coolerco_fn_backup (script '073').
-- Rollback: coolerco_073_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '073', x.fn, x.def, now()
from (
  select 'coolerco_route_auto_wpt' as fn, pg_get_functiondef('public.coolerco_route_auto_wpt()'::regprocedure) as def
  union all select 'coolerco_com_wpt_for_route', pg_get_functiondef('public.coolerco_com_wpt_for_route(uuid)'::regprocedure)
  union all select 'coolerco_com_route_updates', pg_get_functiondef('public.coolerco_com_route_updates(date, text)'::regprocedure)
) x
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '073' and b.fn = x.fn);

-- RouteIQ name -> COM portal user of that slot (fallback: the RouteIQ name itself)
create or replace function public.coolerco_com_routed_user(p_routeiq text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select nullif(s.com_portal_user, '') from public.coolerco_field_slots s
                    where upper(s.routeiq_username) = upper(p_routeiq) and s.active
                    order by (s.com_portal_user is null) limit 1), p_routeiq);
$$;
revoke all on function public.coolerco_com_routed_user(text) from public, anon;
grant execute on function public.coolerco_com_routed_user(text) to authenticated;

-- 1. the trigger, safe on all three tables
create or replace function public.coolerco_route_auto_wpt()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_route uuid; j jsonb := to_jsonb(new); o jsonb;
begin
  begin
    if coalesce((select value #>> '{}' from public.coolerco_settings where key = 'com_auto_wpt'), 'true') <> 'true' then return null; end if;
    if tg_table_name = 'routing_routes' then
      v_route := (j ->> 'id')::uuid;
      if tg_op = 'UPDATE' then
        o := to_jsonb(old);
        if (j ->> 'status') is not distinct from (o ->> 'status') then return null; end if;
      end if;
    else
      v_route := (j ->> 'route_id')::uuid;
    end if;
    if v_route is null then return null; end if;
    perform public.coolerco_com_wpt_for_route(v_route);
  exception when others then
    insert into public.coolerco_engine_log (case_number, event, source, result)
    values (null, 'route_final', 'trigger:' || tg_table_name, jsonb_build_object('route', v_route, 'error', sqlerrm));
  end;
  return null;
end $$;

-- 2 + 3. WPT + routing line for one route
create or replace function public.coolerco_com_wpt_for_route(p_route uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare s record; v jsonb; v_n int := 0; r public.routing_routes; v_to text;
        v_send boolean := coalesce((select com_send_routing from public.coolerco_clients where code = 'MAGNUM'), true);
begin
  select * into r from public.routing_routes where id = p_route;
  if r.id is null or r.status not in ('finalised', 'dispatched', 'partially_completed', 'completed') then return 0; end if;
  if public.coolerco_is_test_db() and not exists (select 1 from public.coolerco_test_routes t where t.route_id = p_route) then return 0; end if;
  v_to := public.coolerco_com_routed_user(r.resource_username);
  for s in select distinct on (st.case_number) st.case_number, c.com_case
             from public.routing_route_stops st
             join public.routing_route_versions rv on rv.id = st.route_version_id and rv.is_current
             join public.coolerco_com_cases c on c.local_case = st.case_number   -- COM (Magnum) cases only
            where st.route_id = p_route and coalesce(st.outcome_status, '') <> 'removed'
              and c.status_reason in ('Open', 'In Progress')
              and not exists (select 1 from public.coolerco_com_updates u
                               where u.case_number in (c.com_case, st.case_number) and u.notification = 'WITHIN PROPOSED TIME' and u.status <> 'skipped')
  loop
    v := public.coolerco_case_apply_event(s.case_number, 'route_final', 'route', null, jsonb_build_object('route_id', p_route),
           coalesce(r.finalised_at, now()), 'Route ' || r.route_number || ' finalised');
    if v ? 'com_update' then v_n := v_n + 1; end if;
    -- routing for the case update file (Portal User Router To / Routed On) while the switch is on
    if v_send and v_to is not null then
      perform public.coolerco_case_apply_event(s.case_number, 'routed', 'route', null,
        jsonb_build_object('route_id', p_route, 'routed_to', v_to, 'route_number', left(r.route_number, 25)),
        coalesce(r.finalised_at, now()), 'Routed on ' || r.route_number);
    end if;
  end loop;
  return v_n;
end $$;

-- 4. Route in COM: on TEST only test routes; Routed To = COM user
create or replace function public.coolerco_com_route_updates(p_date date, p_warehouse text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s record; v jsonb; v_n int := 0; v_skip int := 0; v_test boolean := public.coolerco_is_test_db();
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor', 'supplier']) then raise exception 'Not allowed'; end if;
  for s in select st.case_number, r.route_number, r.resource_username, r.id route_id,
                  coalesce(st.planned_arrival_at, (r.route_date + time '08:00') at time zone 'Africa/Johannesburg') at_time
             from public.routing_routes r
             join public.routing_route_versions rv on rv.route_id = r.id and rv.is_current
             join public.routing_route_stops st on st.route_version_id = rv.id
            where r.route_date = p_date and r.status in ('finalised', 'dispatched', 'partially_completed', 'completed')
              and (p_warehouse is null or r.warehouse_group = public.coolerco_wh_group(p_warehouse))
              and st.outcome_status <> 'removed' and r.resource_username is not null
              and (not v_test or exists (select 1 from public.coolerco_test_routes t where t.route_id = r.id))
            order by r.route_number, st.stop_sequence
  loop
    v := public.coolerco_case_apply_event(s.case_number, 'routed', 'route', null,
           jsonb_build_object('route_id', s.route_id, 'routed_to', public.coolerco_com_routed_user(s.resource_username),
                              'route_number', left(s.route_number, 25)), s.at_time,
           'Routed on ' || s.route_number);
    if v ? 'com_update' then v_n := v_n + 1; else v_skip := v_skip + 1; end if;
  end loop;
  return jsonb_build_object('queued', v_n, 'skipped', v_skip);
end $$;

-- 5. re-queue today's test routes (TEST only; nothing happens on production)
select r.route_number, public.coolerco_com_wpt_for_route(r.id) as wpt_queued
  from public.coolerco_test_routes t join public.routing_routes r on r.id = t.route_id
 where r.route_date = (now() at time zone 'Africa/Johannesburg')::date and public.coolerco_is_test_db();

-- check
select notification, count(*) as lines, string_agg(distinct coalesce(routed_to, '-'), ', ') as routed_to
  from public.coolerco_com_updates
 where created_at >= now() - interval '10 minutes'
 group by notification;
