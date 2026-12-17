-- coolerco_088e · private storage bucket for job card PDFs (17 Dec 2026)
-- TEST already has it. Production needs it before job-card-save runs. Run after 088.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('coolerco-job-cards', 'coolerco-job-cards', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;
-- Rollback (only once the bucket is empty): delete from storage.buckets where id = 'coolerco-job-cards';
