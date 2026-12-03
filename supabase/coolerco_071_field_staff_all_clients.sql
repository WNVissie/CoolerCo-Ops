-- =====================================================================
-- CoolerCo-Ops script 071 - drivers and technicians see every client
-- Wanda 3 Dec 2026: "drivers should not be blocked from any client, we
-- route the complete list to them (combined routes, all clients)".
--
-- What it does (READ only - writing rules stay exactly as they are):
--   * coolerco_is_field_staff()      driver / technician access row, or a
--                                    Field app slot linked to the login
--   * coolerco_magnum_read_blocked() Magnum-blocked AND not field staff
--   * coolerco_can_read_magnum()     can see Magnum OR field staff
--   * coolerco_can_read(client, wh)  can see (client, wh) OR field staff
--   * Magnum guard (049) on 18 tables: the one ALL policy becomes
--     SELECT (field staff may read) + INSERT / UPDATE / DELETE (unchanged)
--   * routing_routes / _versions / _stops read guard: field staff may read
--   * read-only policy "coolerco_field_read" on 9 CoolerCo tables
--   * views coolerco_all_cases / _all_assets / _all_outlets show the
--     Magnum part to field staff
--   * coolerco_route_loads: other clients' load scans readable by field staff
-- Old definitions are saved in coolerco_fn_backup (script '071').
-- Rollback: coolerco_071_rollback.sql
-- Plain ASCII. Safe to run twice.
-- =====================================================================

-- 1. helpers ----------------------------------------------------------
create or replace function public.coolerco_is_field_staff()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select auth.uid() is not null and (
    exists (select 1 from public.coolerco_user_access a
             where a.user_id = auth.uid() and a.active
               and a.role_code in ('driver', 'technician'))
    or exists (select 1 from public.coolerco_field_slots s
                where s.user_id = auth.uid() and s.active));
$$;

create or replace function public.coolerco_magnum_read_blocked()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.coolerco_magnum_blocked() and not public.coolerco_is_field_staff();
$$;

create or replace function public.coolerco_can_read_magnum()
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.coolerco_can_see_magnum() or public.coolerco_is_field_staff();
$$;

create or replace function public.coolerco_can_read(p_client text, p_warehouse text)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select public.coolerco_can_see(p_client, p_warehouse) or public.coolerco_is_field_staff();
$$;

revoke all on function public.coolerco_is_field_staff() from public, anon;
revoke all on function public.coolerco_magnum_read_blocked() from public, anon;
revoke all on function public.coolerco_can_read_magnum() from public, anon;
revoke all on function public.coolerco_can_read(text, text) from public, anon;
grant execute on function public.coolerco_is_field_staff() to authenticated;
grant execute on function public.coolerco_magnum_read_blocked() to authenticated;
grant execute on function public.coolerco_can_read_magnum() to authenticated;
grant execute on function public.coolerco_can_read(text, text) to authenticated;

-- 2. save old definitions (only the first time) -------------------------
insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '071', x.fn, x.def, now()
from (
  select 'view:coolerco_all_cases'   as fn, pg_get_viewdef('public.coolerco_all_cases'::regclass)   as def
  union all
  select 'view:coolerco_all_assets',        pg_get_viewdef('public.coolerco_all_assets'::regclass)
  union all
  select 'view:coolerco_all_outlets',       pg_get_viewdef('public.coolerco_all_outlets'::regclass)
  union all
  select 'coolerco_route_loads', pg_get_functiondef('public.coolerco_route_loads(uuid[])'::regprocedure)
) x
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '071' and b.fn = x.fn);

-- 3. Magnum guard: split the ALL policy into read + write ----------------
do $$
declare t text;
begin
  for t in select tablename from pg_policies
            where schemaname = 'public' and policyname = 'coolerco_magnum_guard' and cmd = 'ALL'
  loop
    execute format('drop policy coolerco_magnum_guard on public.%I', t);
    execute format('create policy coolerco_magnum_guard_sel on public.%I as restrictive for select to public using ((select not public.coolerco_magnum_read_blocked()))', t);
    execute format('create policy coolerco_magnum_guard_ins on public.%I as restrictive for insert to public with check ((select not public.coolerco_magnum_blocked()))', t);
    execute format('create policy coolerco_magnum_guard_upd on public.%I as restrictive for update to public using ((select not public.coolerco_magnum_blocked())) with check ((select not public.coolerco_magnum_blocked()))', t);
    execute format('create policy coolerco_magnum_guard_del on public.%I as restrictive for delete to public using ((select not public.coolerco_magnum_blocked()))', t);
  end loop;
end $$;

-- routing routes / versions / stops: read guard lets field staff through
drop policy if exists coolerco_magnum_guard_read on public.routing_routes;
create policy coolerco_magnum_guard_read on public.routing_routes as restrictive for select to public
  using (((select not public.coolerco_magnum_read_blocked())) or public.coolerco_route_open_to_me(id));
drop policy if exists coolerco_magnum_guard_read on public.routing_route_versions;
create policy coolerco_magnum_guard_read on public.routing_route_versions as restrictive for select to public
  using (((select not public.coolerco_magnum_read_blocked())) or public.coolerco_route_open_to_me(route_id));
drop policy if exists coolerco_magnum_guard_read on public.routing_route_stops;
create policy coolerco_magnum_guard_read on public.routing_route_stops as restrictive for select to public
  using (((select not public.coolerco_magnum_read_blocked())) or public.coolerco_route_open_to_me(route_id));

-- 4. CoolerCo tables: read-only policy for field staff --------------------
do $$
declare t text;
begin
  foreach t in array array['coolerco_cases', 'coolerco_case_events', 'coolerco_assets', 'coolerco_outlets',
                           'coolerco_client_picks', 'coolerco_asset_movements', 'coolerco_expected_returns',
                           'coolerco_pos_warehouse', 'coolerco_test_routes']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists coolerco_field_read on public.%I', t);
      execute format('create policy coolerco_field_read on public.%I for select to authenticated using ((select public.coolerco_is_field_staff()))', t);
    end if;
  end loop;
end $$;

-- 5. views: Magnum part visible to field staff -----------------------------
do $$
declare v text; d text;
begin
  foreach v in array array['coolerco_all_cases', 'coolerco_all_assets', 'coolerco_all_outlets']
  loop
    d := pg_get_viewdef(('public.' || v)::regclass);
    if position('coolerco_can_see_magnum()' in d) > 0 then
      execute format('create or replace view public.%I with (security_invoker = true) as %s', v,
                     replace(rtrim(d, '; ' || chr(10)), 'coolerco_can_see_magnum()', 'coolerco_can_read_magnum()'));
    end if;
  end loop;
end $$;

-- 6. load scans of other clients readable by field staff -----------------
do $$
declare d text;
begin
  d := pg_get_functiondef('public.coolerco_route_loads(uuid[])'::regprocedure);
  if position('public.coolerco_can_see(s.client_code, null)' in d) > 0 then
    execute replace(d, 'public.coolerco_can_see(s.client_code, null)', 'public.coolerco_can_read(s.client_code, null)');
  end if;
end $$;

-- check: should list 4 functions, 18 tables with a _sel guard, 9 field_read policies
select (select count(*) from pg_proc where proname in ('coolerco_is_field_staff', 'coolerco_magnum_read_blocked',
          'coolerco_can_read_magnum', 'coolerco_can_read')) as functions,
       (select count(*) from pg_policies where policyname = 'coolerco_magnum_guard_sel') as guard_sel_tables,
       (select count(*) from pg_policies where policyname = 'coolerco_magnum_guard' and cmd = 'ALL') as old_guard_left,
       (select count(*) from pg_policies where policyname = 'coolerco_field_read') as field_read_policies;
