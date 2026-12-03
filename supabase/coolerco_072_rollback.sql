-- Rollback of script 072 (supervisor closes a COM case). Lines already queued stay in the COM upload queue
-- (skip them there if they must not go to COM). Plain ASCII. Safe to run twice.
drop function if exists public.coolerco_com_office_close(text, text, text, text, text, text, timestamptz, text);
drop function if exists public.coolerco_com_close_options(text);
drop function if exists public.coolerco_com_asset_name(text);
drop function if exists public.coolerco_com_case_find(text);
select count(*) as functions_left from pg_proc
 where proname in ('coolerco_com_case_find', 'coolerco_com_asset_name', 'coolerco_com_close_options', 'coolerco_com_office_close');
