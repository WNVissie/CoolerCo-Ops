-- CoolerCo-Ops 066d - fix found in the end-to-end retest of 30 Nov 2026 (TEST; run after 064 / 066c)
-- coolerco_return_loaded_now (064) booked the return of a not-done cooler with how = 'scan', which the movements table does
-- not allow (camera / scanner / typed / system / screen). So every not-done return failed when it was scanned at receiving.
-- Fix: the same function with how = 'scanner'. Nothing else changes. Rollback: coolerco_066d_rollback.sql
do $$
declare d text;
begin
  d := pg_get_functiondef('public.coolerco_return_loaded_now(text,text,text,text)'::regprocedure);
  if position('''scan'', m.expected' in d) = 0 then raise notice '066d: already fixed'; return; end if;
  execute replace(replace(d, '''scan'', m.expected', '''scanner'', m.expected'), '''Ready to Work'', ''scan'',', '''Ready to Work'', ''scanner'',');
end $$;
select 'ok 066d' as result, (select prosrc like '%''scanner'', m.expected%' from pg_proc where proname = 'coolerco_return_loaded_now') as fixed;
