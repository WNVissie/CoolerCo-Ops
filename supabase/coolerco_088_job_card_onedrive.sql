-- 088 · Job card PDF + save to a shared folder (OneDrive first)            TEST first · additive only · 17 Dec 2026
-- Wanda 17 Dec: one PDF per completed job card, saved to
--   <top folder> / <Responsible Ordering Party> / <yyyy-mm> / <case number>.pdf
-- The save location is a setting (drive + top folder) so it can change later (her OneDrive now, a Magnum location later).
-- CoolerCo creates a missing month folder; a missing concessionaire folder is created too and Wanda is told, so she can share it.
-- Nothing here writes to COM. Rollback: coolerco_088_rollback.sql

-- 1. Where job cards are saved (one row)
create table if not exists public.coolerco_job_card_destination (
  id int primary key default 1 check (id = 1),
  provider text not null default 'onedrive' check (provider in ('onedrive')),
  top_folder text not null default 'Job cards',          -- path inside the drive, e.g. 'Magnum/Job cards'
  enabled boolean not null default false,               -- off until the drive is connected and Wanda says go
  notify_email text,                                    -- told when a new concessionaire folder is made
  updated_at timestamptz not null default now()
);
insert into public.coolerco_job_card_destination (id) values (1) on conflict do nothing;

-- 2. The drive sign-in (server only; never readable from the app)
create table if not exists public.coolerco_drive_auth (
  provider text primary key,
  refresh_token text,
  account_name text,
  connected_at timestamptz,
  connect_state text,
  connect_state_expires timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

-- 3. One row per completed job card: PDF made → saved to the drive
create table if not exists public.coolerco_job_card_files (
  id uuid primary key default gen_random_uuid(),
  job_card_id uuid not null unique,
  case_number text,
  ordering_party text,
  pdf_path text,                 -- in private bucket coolerco-job-cards
  pdf_bytes int,
  status text not null default 'pending' check (status in ('pending','pdf_made','saved','failed','skipped')),
  dest_path text,
  dest_item_id text,
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists coolerco_job_card_files_status_idx on public.coolerco_job_card_files (status, created_at);

-- 4. Concessionaire folders CoolerCo had to create (so Wanda shares them)
create table if not exists public.coolerco_job_card_new_folders (
  id uuid primary key default gen_random_uuid(),
  ordering_party text not null,
  folder_path text not null,
  created_at timestamptz not null default now(),
  emailed boolean not null default false
);

alter table public.coolerco_job_card_destination enable row level security;
alter table public.coolerco_drive_auth enable row level security;
alter table public.coolerco_job_card_files enable row level security;
alter table public.coolerco_job_card_new_folders enable row level security;
revoke all on public.coolerco_drive_auth from anon, authenticated;
revoke all on public.coolerco_job_card_files, public.coolerco_job_card_new_folders, public.coolerco_job_card_destination from anon;
-- staff can see the setting and the save log (read only); changes go through the server
grant select on public.coolerco_job_card_destination, public.coolerco_job_card_files, public.coolerco_job_card_new_folders to authenticated;
drop policy if exists coolerco_jcd_read on public.coolerco_job_card_destination;
create policy coolerco_jcd_read on public.coolerco_job_card_destination for select to authenticated using (true);
drop policy if exists coolerco_jcf_read on public.coolerco_job_card_files;
create policy coolerco_jcf_read on public.coolerco_job_card_files for select to authenticated using (true);
drop policy if exists coolerco_jcnf_read on public.coolerco_job_card_new_folders;
create policy coolerco_jcnf_read on public.coolerco_job_card_new_folders for select to authenticated using (true);

-- 5. Queue a PDF when a completed job card arrives (field app inserts the job card row)
create or replace function public.coolerco_job_card_queue_pdf() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.outcome = 'completed' then
    insert into public.coolerco_job_card_files (job_card_id, case_number)
    values (new.id, new.case_number) on conflict (job_card_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.coolerco_job_card_queue_pdf() from public, anon, authenticated;
drop trigger if exists coolerco_job_card_queue_pdf on public.coolerco_field_job_cards;
create trigger coolerco_job_card_queue_pdf after insert on public.coolerco_field_job_cards
  for each row execute function public.coolerco_job_card_queue_pdf();
