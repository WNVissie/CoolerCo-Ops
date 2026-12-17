-- 088b (PRODUCTION RTMA_Ops) · run job-card-save every 5 minutes. Run last, once OneDrive is connected on production.
-- pg_net and pg_cron are already on in production.
select cron.unschedule('coolerco_job_card_save') where exists (select 1 from cron.job where jobname = 'coolerco_job_card_save');
select cron.schedule('coolerco_job_card_save', '*/5 * * * *', $$
  select net.http_post(url := 'https://' || 'abgxjfeofgvimmimxvpa' || '.supabase.co/functions/v1/job-card-save',
                       headers := '{"content-type":"application/json"}'::jsonb, body := '{}'::jsonb);
$$);
-- Undo: select cron.unschedule('coolerco_job_card_save');
