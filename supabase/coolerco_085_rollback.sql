-- 085 ROLLBACK: stops the day-end schedule and removes the recon objects (only CoolerCo recon data is lost)
select cron.unschedule('coolerco_recon_day_end') where exists (select 1 from cron.job where jobname = 'coolerco_recon_day_end');
drop function if exists public.coolerco_recon_signoff(uuid, text, text);
drop function if exists public.coolerco_recon_resolve(uuid, text);
drop function if exists public.coolerco_recon_run(text, text);
drop table if exists public.coolerco_recon_signoffs;
drop table if exists public.coolerco_recon_lines;
drop table if exists public.coolerco_recon_runs;
select 'coolerco_085 rolled back' as result;
