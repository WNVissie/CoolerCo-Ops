-- CoolerCo-Ops 068 - light / cosmetic repairs get 72 working hours (Wanda 30 Nov 2026)
-- A Repair at Shopper POS with priority Low (the portal gives Low for "Light not working", "Door, lid or seal damaged" and
-- "Branding / decal damaged" - the cooler still works) gets the new SLA class E = 72 working hours (Mon-Fri 08:00-17:00,
-- public holidays skipped). Urgent and normal repairs keep A / B. Data only (self-managed clients: Demo, Demo Foods, Tiger).
-- Rollback: coolerco_068_rollback.sql
insert into public.coolerco_sla_classes (code, label, working_hours, sort_order)
values ('E', 'E - 72 working hours (light / cosmetic repair)', 72, 5)
on conflict (code) do update set label = excluded.label, working_hours = excluded.working_hours, active = true, updated_at = now();

insert into public.coolerco_sla_class_rules (client_code, case_type, priority, sla_class, note)
values ('*', 'Repair at Shopper POS', 'Low', 'E', 'Light / cosmetic repair, cooler still working (Wanda 30 Nov 2026)')
on conflict (client_code, case_type, priority) do update set sla_class = 'E', active = true, note = excluded.note, updated_at = now();

select 'ok 068' as result,
       public.coolerco_sla_class_for('DEMO', 'Repair at Shopper POS', 'Low') as light_repair_class,
       public.coolerco_sla_class_for('DEMO', 'Repair at Shopper POS', 'High') as urgent_repair_class;
