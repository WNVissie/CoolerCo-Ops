-- Rollback of script 088: load scan check and post back to 069, no store-scan pick, no new functions.
-- Tables coolerco_scan_flow and coolerco_route_load_counts and the column coolerco_field_load_scans.flow_note
-- are kept (add-only rule); drop them by hand if wanted. Picks already made stay. Plain ASCII.
do $$
declare r record;
begin
  for r in select fn, def from public.coolerco_fn_backup where script = '088' loop
    execute r.def;
  end loop;
end $$;
drop trigger if exists coolerco_job_card_flow_pick on public.coolerco_field_job_cards;
drop function if exists public.coolerco_trg_job_card_flow_pick();
drop function if exists public.coolerco_route_load_check(uuid);
drop function if exists public.coolerco_route_load_count_set(uuid, text, text, integer);
drop function if exists public.coolerco_scan_flow_model_check(text, text);
drop function if exists public.coolerco_scan_flow_make_pick(uuid, text, jsonb, text, text, text, timestamptz);
drop function if exists public.coolerco_scan_flow_match(uuid, text, text, boolean);
drop function if exists public.coolerco_scan_flow_has_pick(text, uuid);
drop function if exists public.coolerco_scan_flow_set(text, text, text);
drop function if exists public.coolerco_scan_flows();
drop function if exists public.coolerco_scan_flow_for_routes(uuid[]);
drop function if exists public.coolerco_scan_flow_for_case(text, uuid);
drop function if exists public.coolerco_scan_flow_level(text, text);
drop function if exists public.coolerco_scan_flow_client(text);
select count(*) as restored from public.coolerco_fn_backup where script = '088';
