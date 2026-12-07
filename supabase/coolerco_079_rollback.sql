-- 079 ROLLBACK: removes coolerco_case_progress and puts the old Gauteng pin back. Plain ASCII.
drop function if exists public.coolerco_case_progress(text[]);
update public.coolerco_warehouse_pins set latitude = -26.039, longitude = 28.232 where warehouse_code = 'JHB' and latitude = -26.1019 and longitude = 28.2633;
select 'coolerco_079 rolled back' as result;
