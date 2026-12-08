-- =====================================================================
-- 082  Workshop tab: COM UAT test cases were cut off (Wanda 8 Dec 2026)
-- coolerco_com_workshop_candidates returned the 500 newest open workshop cases by created_on;
-- the COM UAT test copies (UAT-CAS-...) carry old created_on dates, so they never made the list
-- (e.g. UAT-CAS-160337-Z3T5B6, Repair at Workshop, In Progress, RTMA Gauteng).
-- Now: cases with a step already queued come first, then UAT test cases, then newest; limit 1000.
-- Same columns and rights as before. Old definition saved in coolerco_fn_backup (script '082').
-- Rollback: coolerco_082_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================
insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '082', 'coolerco_com_workshop_candidates', pg_get_functiondef('public.coolerco_com_workshop_candidates(text)'::regprocedure), now()
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '082' and b.fn = 'coolerco_com_workshop_candidates');

create or replace function public.coolerco_com_workshop_candidates(p_warehouse text default null)
returns table(case_number text, case_type text, status_reason text, warehouse text, asset text, created_on timestamptz, queued text)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.local_case, x.case_type, x.status_reason, x.warehouse_workshop, x.asset, x.created_on, x.queued
    from (
      select c.local_case, c.case_type, c.status_reason, c.warehouse_workshop, coalesce(c.asset_repaired, c.mapped_asset) as asset, c.created_on,
             (select string_agg(u.notification || ' (' || u.status || ')', ', ') from public.coolerco_com_updates u
               where u.case_number = c.com_case and u.status <> 'skipped') as queued
        from public.coolerco_com_cases c
       where public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor', 'supplier'])
         and c.case_type in ('Repair at Workshop', 'Decal @WH') and c.status_reason in ('Open', 'In Progress', 'In Service')
         and (p_warehouse is null or p_warehouse = '' or c.warehouse_workshop = coalesce((select com_name from public.coolerco_warehouse_settings where warehouse_code = p_warehouse), p_warehouse))
    ) x
   order by (x.queued is not null) desc, (x.local_case like 'UAT-%') desc, x.created_on desc nulls last
   limit 1000
$$;

select 'coolerco_082 applied' as result;
