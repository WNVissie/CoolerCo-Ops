-- Rollback 088 (TEST). Delete the edge functions job-card-save and drive-connect in Supabase first.
-- PDFs already saved to OneDrive stay there. PDFs in bucket coolerco-job-cards stay until the bucket is emptied in Storage.
drop trigger if exists coolerco_job_card_queue_pdf on public.coolerco_field_job_cards;
drop function if exists public.coolerco_job_card_queue_pdf();
drop table if exists public.coolerco_job_card_new_folders;
drop table if exists public.coolerco_job_card_files;
drop table if exists public.coolerco_drive_auth;
drop table if exists public.coolerco_job_card_destination;
-- 088b (if run): select cron.unschedule('coolerco_job_card_save');
