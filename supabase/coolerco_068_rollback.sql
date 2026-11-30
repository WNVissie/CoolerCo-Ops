-- Rollback of 068: light / cosmetic repairs go back to the normal repair class (B).
delete from public.coolerco_sla_class_rules where client_code = '*' and case_type = 'Repair at Shopper POS' and priority = 'Low' and sla_class = 'E';
update public.coolerco_sla_classes set active = false where code = 'E';
select 'ok 068 rolled back' as result;
