-- Rollback of 070 (TEST ONLY): picking functions back, UAT coolers + view gone, UAT cases off Gauteng, COM users cleared.
do $$ declare b record; begin
  if not public.coolerco_is_test_db() then raise exception 'TEST only'; end if;
  for b in select distinct on (fn) fn, def from public.coolerco_fn_backup where script = '070' order by fn, saved_at loop
    execute b.def;
  end loop;
end $$;
delete from public.coolerco_fn_backup where script = '070';
drop view if exists public.coolerco_pick_assets;
drop table if exists public.coolerco_uat_assets;
delete from public.coolerco_cases where created_by_label = 'COM UAT import 070'
   and not exists (select 1 from public.routing_route_stops s where s.case_number = coolerco_cases.case_number);
update public.coolerco_cases set warehouse_code = null, warehouse_workshop = null where case_number like 'UAT-CAS-%';
update public.coolerco_field_slots set com_portal_user = null where routeiq_username = 'DEMOGTD1' and com_portal_user = 'RTMAPED1';
update public.coolerco_field_slots set com_portal_user = null where routeiq_username = 'DEMOGTT1' and com_portal_user = 'RTMAPEWS1';
update public.coolerco_warehouse_settings set com_workshop_user = null where warehouse_code = 'JHB' and com_workshop_user = 'RTMAPEWS1';
select 'ok 070 rolled back' as result;
