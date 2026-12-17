-- coolerco_088d · job card folder alias (TEST first, 17 Dec 2026)
-- Sends an ordering party's job cards to a folder with another name.
-- Wanda's choice (17 Dec): the 3 COM cases named "BERNARD BIGARA ENTERPRISES" (no PTY LTD)
-- go into her existing "BERNARD BIGARA ENTERPRISES PTY LTD" folder.
-- Rollback: drop table if exists public.coolerco_job_card_folder_alias;
create table if not exists public.coolerco_job_card_folder_alias (
  ordering_party text primary key,
  folder_name text not null,
  note text,
  created_at timestamptz not null default now()
);
alter table public.coolerco_job_card_folder_alias enable row level security;
insert into public.coolerco_job_card_folder_alias (ordering_party, folder_name, note)
values ('BERNARD BIGARA ENTERPRISES', 'BERNARD BIGARA ENTERPRISES PTY LTD', 'Same concessionaire, COM name without PTY LTD')
on conflict (ordering_party) do nothing;
