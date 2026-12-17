-- 088b · run job-card-save every 5 minutes (TEST). Run in the TEST SQL editor when the OneDrive test is ready.
-- Turns on pg_net (Supabase's built-in HTTP extension) so cron can call the edge function.
create extension if not exists pg_net;
select cron.unschedule('coolerco_job_card_save') where exists (select 1 from cron.job where jobname = 'coolerco_job_card_save');
select cron.schedule('coolerco_job_card_save', '*/5 * * * *', $$
  select net.http_post(url := 'https://' || 'laljfgwngculogdzmqiu' || '.supabase.co/functions/v1/job-card-save',
                       headers := '{"content-type":"application/json"}'::jsonb, body := '{}'::jsonb);
$$);
-- Undo: select cron.unschedule('coolerco_job_card_save');
