-- Rollback of 066b (TEST only): the demo slots and the 10 extra demo coolers (coolers only when no case or movement uses them).
delete from public.coolerco_field_slots where notes = 'e2e demo 066b';
delete from public.coolerco_assets a
 where a.notes like '%e2e demo 066b%' and a.client_code = 'DEMO'
   and not exists (select 1 from public.coolerco_cases k where k.client_code = 'DEMO' and a.asset_number in (k.asset_delivered, k.asset_removed, k.asset_repaired))
   and not exists (select 1 from public.coolerco_asset_movements m where m.client_code = 'DEMO' and m.asset = a.asset_number);
