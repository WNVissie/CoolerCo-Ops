-- =====================================================================
-- 081  Fault + repair codes and spares on the job card (Wanda 7 Dec 2026)
-- "Add repair and fault codes to the job cards (repairs) and a dropdown for spares from the spares list.
--  I will map the final repairs tomorrow to the COM repair codes. We won't send the fault codes but keep them."
-- Until now the repair was free text, and that text went to COM as the repair name - COM does not know it, so the
-- Case Repair line would fail. Now:
--   1. coolerco_job_codes - one list per client of FAULT and REPAIR codes the technician chooses from.
--      repair rows carry com_repair_name = the exact COM "Repair" name sent in the Case Repair file
--      (empty = not mapped yet = not sent to COM). Admin roles maintain it (Wanda maps the final list).
--      Seeded so it works today:
--        MAGNUM repairs  = the 103 repair names COM itself uses (from the COM repairs download), already mapped 1:1
--        MAGNUM faults   = the portal problem list (coolerco_symptoms) - kept in CoolerCo only, never sent
--        other clients   = their own codes from coolerco_fault_codes (Demo)
--   2. coolerco_field_job_cards + fault_code, fault_name, repairs (jsonb list of chosen repairs).
--      Spares keep using the existing spares column, now filled from the SmartSpares spare list (spare_items).
--   3. coolerco_job_card_com_repair (trigger): one Case Repair line per chosen repair that has a COM repair name;
--      fault code kept on the line but not sent. Free text alone no longer creates a COM line (logged instead).
-- Old trigger function saved in coolerco_fn_backup (script '081'). Rollback: coolerco_081_rollback.sql.
-- Plain ASCII. Safe to run twice.
-- =====================================================================

create table if not exists public.coolerco_job_codes (
  id uuid primary key default gen_random_uuid(),
  client_code text not null default 'MAGNUM',
  kind text not null check (kind in ('fault', 'repair')),
  code text not null,
  name text not null,
  com_repair_name text,
  case_types text[],
  active boolean not null default true,
  sort_order int not null default 100,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  unique (client_code, kind, code)
);
alter table public.coolerco_job_codes enable row level security;
drop policy if exists coolerco_job_codes_read on public.coolerco_job_codes;
create policy coolerco_job_codes_read on public.coolerco_job_codes for select to authenticated using (true);
drop policy if exists coolerco_job_codes_admin on public.coolerco_job_codes;
create policy coolerco_job_codes_admin on public.coolerco_job_codes for all to authenticated
  using (public.coolerco_has_role(array['system_admin', 'administrator', 'manager']))
  with check (public.coolerco_has_role(array['system_admin', 'administrator', 'manager']));
grant select, insert, update, delete on public.coolerco_job_codes to authenticated;

-- MAGNUM repairs = the names COM uses, most used first
insert into public.coolerco_job_codes (client_code, kind, code, name, com_repair_name, sort_order)
select 'MAGNUM', 'repair', 'R' || lpad(row_number() over (order by n desc, repair_name)::text, 3, '0'), repair_name, repair_name,
       row_number() over (order by n desc, repair_name)
  from (select trim(repair_name) repair_name, count(*) n from public.case_repairs where coalesce(trim(repair_name), '') <> '' group by 1) r
on conflict (client_code, kind, code) do nothing;

-- MAGNUM faults = the portal problem list (CoolerCo only)
insert into public.coolerco_job_codes (client_code, kind, code, name, sort_order)
select 'MAGNUM', 'fault', s.code, s.label, s.sort_order from public.coolerco_symptoms s where s.active
on conflict (client_code, kind, code) do nothing;

-- other clients: their existing fault / repair codes
insert into public.coolerco_job_codes (client_code, kind, code, name, com_repair_name, sort_order)
select f.client_code, case when f.code_type = 'Fault' then 'fault' else 'repair' end, f.code, f.description, null, 100
  from public.coolerco_fault_codes f where f.active and f.code_type in ('Fault', 'Repair')
on conflict (client_code, kind, code) do nothing;

alter table public.coolerco_field_job_cards add column if not exists fault_code text;
alter table public.coolerco_field_job_cards add column if not exists fault_name text;
alter table public.coolerco_field_job_cards add column if not exists repairs jsonb not null default '[]'::jsonb;

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '081', 'coolerco_job_card_com_repair', pg_get_functiondef('public.coolerco_job_card_com_repair()'::regprocedure), now()
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '081' and b.fn = 'coolerco_job_card_com_repair');

create or replace function public.coolerco_job_card_com_repair()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare k record; r jsonb; n int := 0; v_user text;
begin
  begin
    if coalesce(new.service_result, 'service_completed') <> 'service_completed'
       or new.case_type not in ('Repair at Workshop', 'Repair at Shopper POS') then return new; end if;
    select com_case as case_number, case_type, warehouse_workshop, asset_repaired, mapped_asset into k from public.coolerco_com_cases
     where new.case_number in (com_case, local_case) limit 1;
    if k.case_number is null then return new; end if;   -- COM cases only
    v_user := public.coolerco_com_user_for(new.created_by, k.case_type, k.warehouse_workshop, new.driver_username);
    for r in select * from jsonb_array_elements(coalesce(new.repairs, '[]'::jsonb)) loop
      if coalesce(r ->> 'com_repair_name', '') = '' then continue; end if;   -- not mapped to a COM repair yet: kept on the job card only
      insert into public.coolerco_com_case_repairs (case_number, case_type, warehouse, fault_code, fault_name, repair_code, repair_name,
                                                    quantity, notes, asset_ref, source, source_id, created_by, notified_by_portal_user)
      values (k.case_number, k.case_type, k.warehouse_workshop, new.fault_code, new.fault_name, r ->> 'code', left(r ->> 'com_repair_name', 200),
              1, new.repair_details, coalesce(k.asset_repaired, k.mapped_asset), 'job_card', new.id, new.created_by, v_user);
      n := n + 1;
    end loop;
    if n = 0 then
      insert into public.coolerco_engine_log (case_number, event, source, result)
      values (new.case_number, 'com_repair', 'job_card', jsonb_build_object('skipped', 'no repair with a COM repair name', 'repair_details', new.repair_details));
    end if;
  exception when others then
    insert into public.coolerco_engine_log (case_number, event, source, result) values (new.case_number, 'com_repair', 'job_card', jsonb_build_object('error', sqlerrm));
  end;
  return new;
end $$;

select 'coolerco_081 applied' as result,
       (select count(*) from public.coolerco_job_codes where kind = 'repair') as repair_codes,
       (select count(*) from public.coolerco_job_codes where kind = 'fault') as fault_codes,
       (select count(*) from public.spare_items where is_active) as spares;
