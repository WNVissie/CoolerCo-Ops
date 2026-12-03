-- =====================================================================
-- Rollback of script 071 (field staff see every client)
-- Puts back the 049 Magnum guard, the old read guards, the old views and
-- coolerco_route_loads (from coolerco_fn_backup '071'), then drops 071's
-- policies and functions. Plain ASCII. Safe to run twice.
-- =====================================================================

-- 1. Magnum guard back to one ALL policy
do $$
declare t text;
begin
  for t in select tablename from pg_policies where schemaname = 'public' and policyname = 'coolerco_magnum_guard_sel'
  loop
    execute format('drop policy if exists coolerco_magnum_guard_sel on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_ins on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_upd on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_del on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard on public.%I', t);
    execute format('create policy coolerco_magnum_guard on public.%I as restrictive for all to public using ((select not public.coolerco_magnum_blocked())) with check ((select not public.coolerco_magnum_blocked()))', t);
  end loop;
end $$;

-- 2. routing read guards as in 066
drop policy if exists coolerco_magnum_guard_read on public.routing_routes;
create policy coolerco_magnum_guard_read on public.routing_routes as restrictive for select to public
  using (((select not public.coolerco_magnum_blocked())) or public.coolerco_route_open_to_me(id));
drop policy if exists coolerco_magnum_guard_read on public.routing_route_versions;
create policy coolerco_magnum_guard_read on public.routing_route_versions as restrictive for select to public
  using (((select not public.coolerco_magnum_blocked())) or public.coolerco_route_open_to_me(route_id));
drop policy if exists coolerco_magnum_guard_read on public.routing_route_stops;
create policy coolerco_magnum_guard_read on public.routing_route_stops as restrictive for select to public
  using (((select not public.coolerco_magnum_blocked())) or public.coolerco_route_open_to_me(route_id));

-- 3. field read policies off
do $$
declare t text;
begin
  for t in select tablename from pg_policies where schemaname = 'public' and policyname = 'coolerco_field_read'
  loop
    execute format('drop policy coolerco_field_read on public.%I', t);
  end loop;
end $$;

-- 4. views and coolerco_route_loads back
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '071' loop
    if r.fn like 'view:%' then
      execute format('create or replace view public.%I with (security_invoker = true) as %s',
                     substr(r.fn, 6), rtrim(r.def, '; ' || chr(10)));
    else
      execute r.def;
    end if;
  end loop;
end $$;

-- 5. 071 functions
drop function if exists public.coolerco_can_read(text, text);
drop function if exists public.coolerco_can_read_magnum();
drop function if exists public.coolerco_magnum_read_blocked();
drop function if exists public.coolerco_is_field_staff();

select (select count(*) from pg_policies where policyname = 'coolerco_magnum_guard' and cmd = 'ALL') as guard_all_tables,
       (select count(*) from pg_policies where policyname = 'coolerco_field_read') as field_read_left;
