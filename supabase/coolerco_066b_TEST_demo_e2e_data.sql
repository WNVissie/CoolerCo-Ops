-- 066b TEST ONLY - demo data for the end-to-end walk-through (Wanda 30 Nov). Needs 066.
--  * 10 more DEMO coolers in Demo Gauteng (WH-DM-JHB), Ready to Work, DM000071-DM000080 (4 without a barcode label yet,
--    so the "print the barcode before it leaves" step can be shown).
--  * Demo driver + technician slots in Gauteng linked to the demo logins dmd001 / dmt001 (their My trip then shows
--    the test routes built on DEMOGTD1 / DEMOGTT1).
-- Rollback: coolerco_066b_rollback_TEST.sql (removes exactly these rows; coolers only when no case uses them).
do $$ begin
  if not public.coolerco_is_test_db() then raise exception '066b is for the TEST database only'; end if;
end $$;

insert into public.coolerco_assets (client_code, asset_number, serial_number, model_code, branding, condition, status,
       location_type, location_code, warehouse_code, purchase_date, has_label, notes, updated_by)
select 'DEMO', v.n, v.s, v.m, v.b, v.c, 'In warehouse, ready to work', 'Warehouse', 'WH-DM-JHB', 'WH-DM-JHB', v.d, v.l, 'e2e demo 066b', 'e2e demo 066b'
  from (values
    ('DM000071', 'DEMO-SN-710071', 'DM-UC350', 'Demo Ice',    'Good', date '2025-03-15', false),
    ('DM000072', 'DEMO-SN-710072', 'DM-UF400', 'Demo Dairy',  'Good', date '2025-05-15', false),
    ('DM000073', 'DEMO-SN-710073', 'DM-CF300', 'Demo Ice',    'New',  date '2026-08-15', false),
    ('DM000074', 'DEMO-SN-710074', 'DM-CT90',  'Demo Snacks', 'New',  date '2026-09-15', false),
    ('DM000075', 'DEMO-SN-710075', 'DM-UC350', 'Demo Snacks', 'Good', date '2024-11-15', true),
    ('DM000076', 'DEMO-SN-710076', 'DM-UF400', 'Demo Ice',    'Good', date '2024-07-15', true),
    ('DM000077', 'DEMO-SN-710077', 'DM-CF500', 'Demo Dairy',  'Good', date '2025-01-15', true),
    ('DM000078', 'DEMO-SN-710078', 'DM-UF700', 'Demo Ice',    'New',  date '2026-10-15', true),
    ('DM000079', 'DEMO-SN-710079', 'DM-CF300', 'Demo Dairy',  'Good', date '2024-02-15', true),
    ('DM000080', 'DEMO-SN-710080', 'DM-CT90',  'Demo Ice',    'Good', date '2025-06-15', true)
  ) v(n, s, m, b, c, d, l)
 where not exists (select 1 from public.coolerco_assets a where a.client_code = 'DEMO' and a.asset_number = v.n);

insert into public.coolerco_field_slots (warehouse_code, worker_type, slot_no, routeiq_username, person_name, user_id, active, notes, updated_by)
select 'JHB', v.t, 91, v.r, v.p, (select id from auth.users where email = v.e), true, 'e2e demo 066b', 'e2e demo 066b'
  from (values ('driver', 'DEMOGTD1', 'Thabo (Demo driver)', 'dmd001@field.smartpartners.co.za'),
               ('technician', 'DEMOGTT1', 'Lerato (Demo technician)', 'dmt001@field.smartpartners.co.za')) v(t, r, p, e)
 where not exists (select 1 from public.coolerco_field_slots s where s.routeiq_username = v.r)
   and not exists (select 1 from public.coolerco_field_slots s where s.user_id = (select id from auth.users where email = v.e));

select (select count(*) from public.coolerco_assets where notes = 'e2e demo 066b') as demo_coolers_added,
       (select count(*) from public.coolerco_field_slots where notes = 'e2e demo 066b') as demo_slots_added;
