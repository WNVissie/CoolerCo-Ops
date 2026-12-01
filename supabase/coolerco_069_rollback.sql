-- Rollback of 069 (Load truck scans). Movements already written stay in the history (they are records of what happened).
drop function if exists public.coolerco_route_loads(uuid[]);
drop trigger if exists coolerco_load_scan_post on public.coolerco_field_load_scans;
drop trigger if exists coolerco_load_scan_check on public.coolerco_field_load_scans;
drop function if exists public.coolerco_trg_load_scan_post();
drop function if exists public.coolerco_trg_load_scan_check();
drop table if exists public.coolerco_field_load_scans;
select 'ok 069 rolled back' as result;
