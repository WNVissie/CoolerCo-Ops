-- =====================================================================
-- 083  Workshop job card on the phone (Wanda 8 Dec 2026)
-- "It will be a technician, or the office can close for them on the portal. It should be the same as Repair at POS,
--  but it is only in the workshop. The reasons for closure will be different."
-- Workshop repairs (Repair at Workshop, Decal @WH) are not on a route, so:
--   1. coolerco_field_job_cards.stop_id may be empty (workshop job cards have no stop / route).
--   2. coolerco_field_workshop_cases() - the open workshop cases the signed-in user may see:
--      Magnum COM cases + COM UAT test copies (coolerco_com_cases) and CoolerCo cases of self-managed clients
--      (coolerco_cases), for the warehouses on the user's access rows (or all, for all-scope users).
--   3. coolerco_field_workshop_outcomes(case) - the closure reasons for that case from the case rules
--      (Completed + the not-done reasons of its case type, e.g. Lack of material, Repair failed) - for any
--      signed-in user who may see the case (the office options need an office role, a technician may not have one).
-- The job card itself goes through the same triggers as a POS repair: repairs -> COM Case Repair lines,
-- rules -> SERVICE COMPLETE / not-done notification. Rollback: coolerco_083_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================

alter table public.coolerco_field_job_cards alter column stop_id drop not null;

create or replace function public.coolerco_field_workshop_cases()
returns table(case_number text, com_case text, client_code text, case_type text, status_reason text, warehouse text,
              asset_repaired text, point_of_sale text, pos_local_code text, created_on timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  with my_wh as (
    select s.com_name from public.coolerco_warehouse_settings s
     where public.coolerco_scope_all() or s.warehouse_code = any (public.coolerco_my_warehouses())
  ), u as (
  select c.local_case as case_number, c.com_case, 'MAGNUM'::text as client_code, c.case_type, c.status_reason, c.warehouse_workshop as warehouse,
         coalesce(c.asset_repaired, c.mapped_asset) as asset_repaired, null::text as point_of_sale, null::text as pos_local_code, c.created_on
    from public.coolerco_com_cases c
   where auth.uid() is not null and public.coolerco_can_see_magnum()
     and c.case_type in ('Repair at Workshop', 'Decal @WH') and c.status_reason in ('Open', 'In Progress', 'In Service')
     and c.warehouse_workshop in (select com_name from my_wh)
  union all
  select k.case_number, null, k.client_code, k.case_type, k.status_reason, k.warehouse_workshop,
         k.asset_repaired, k.point_of_sale, k.pos_local_code, k.created_on
    from public.coolerco_cases k
   where auth.uid() is not null
     and k.case_type in ('Repair at Workshop', 'Decal @WH') and k.status_reason in ('Open', 'In Progress', 'In Service', 'Planned', 'Waiting', 'On Hold')
     and public.coolerco_can_see(k.client_code, (select s.warehouse_code from public.coolerco_warehouse_settings s where s.com_name = k.warehouse_workshop limit 1))
     and not exists (select 1 from public.coolerco_com_cases x where x.local_case = k.case_number)
  )
  select * from u order by (u.case_number like 'UAT-%') desc, u.created_on desc nulls last limit 1000
$$;
grant execute on function public.coolerco_field_workshop_cases() to authenticated;

create or replace function public.coolerco_field_workshop_outcomes(p_case text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_type text; v_client text; v_out jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('error', 'sign_in'); end if;
  select w.case_type, w.client_code into v_type, v_client from public.coolerco_field_workshop_cases() w where w.case_number = p_case limit 1;
  if v_type is null then return jsonb_build_object('error', 'not_found'); end if;
  select coalesce(jsonb_agg(o order by o ->> 'sort'), '[]') into v_out from (
    select jsonb_build_object('key', 'completed', 'kind', 'done', 'label', 'Completed', 'notification', r.notification, 'sort', '0') o
      from public.coolerco_case_rules r
     where r.active and r.allowed and r.case_type = v_type and r.event = 'completed' and r.client_code in (v_client, '*')
       and (v_client <> 'MAGNUM' or r.notification is not null)
     order by (r.client_code = '*') limit 1
  ) a(o)
  ;
  select v_out || coalesce(jsonb_agg(jsonb_build_object('key', fr.code, 'kind', 'not_done', 'label', fr.label, 'needs_note', fr.needs_note,
                                                        'notification', r.notification, 'sort', '1' || fr.label) order by fr.label), '[]')
    into v_out
    from public.coolerco_field_reasons fr
    join public.coolerco_event_codes ec on ec.code = fr.code
    join lateral (select x.notification from public.coolerco_case_rules x
                   where x.active and x.allowed and x.case_type = v_type and x.event = ec.event and x.client_code in (v_client, '*')
                     and (v_client <> 'MAGNUM' or x.notification is not null)
                   order by (x.client_code = '*') limit 1) r on true
   where fr.active;
  return jsonb_build_object('case', p_case, 'case_type', v_type, 'client_code', v_client, 'outcomes', v_out);
end $$;
grant execute on function public.coolerco_field_workshop_outcomes(text) to authenticated;

select 'coolerco_083 applied' as result;
