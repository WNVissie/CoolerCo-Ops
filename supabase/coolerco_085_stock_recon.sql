-- =====================================================================
-- 085  Magnum stock recon: CoolerCo vs COM, day end after the 21:00 COM download (Wanda 8 Dec 2026)
-- "Show the stock as we move through our process in CoolerCo, and when the upload is done the stock is matched or
--  flagged - a day-end recon. The last upload is at 21:00, so after that."
-- Like a bank recon: CoolerCo = the cash book (every step written as it happens), COM = the bank statement
-- (catches up 4x a day). Each cooler CoolerCo touched gets one result:
--   matched  - COM shows what CoolerCo expects
--   timing   - they differ, but a CoolerCo step not yet sent / not yet Done in COM explains it (clears itself)
--   flagged  - they differ and nothing explains it, or a timing item is older than a day (stuck) -> someone acts
-- Adds (all new coolerco_ objects; COM data is only read):
--   coolerco_recon_runs / coolerco_recon_lines / coolerco_recon_signoffs
--   coolerco_recon_run(kind, warehouse) - builds a run (day_end from the schedule, manual from the screen)
--   coolerco_recon_resolve(line, note) / coolerco_recon_signoff(run, warehouse, note) - supervisor actions
--   schedule coolerco_recon_day_end: every day 19:30 UTC = 21:30 SA time (after the 21:00 COM download)
-- Scope: Magnum coolers CoolerCo touched since the last day-end run (picked, loaded, delivered, collected,
-- repaired, bay-scanned, steps on the COM queue) + the coolers still flagged and not resolved in the last run.
-- Rollback: coolerco_085_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================

create table if not exists public.coolerco_recon_runs (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'manual' check (kind in ('day_end', 'manual')),
  run_at timestamptz not null default now(),
  window_from timestamptz,
  com_data_at timestamptz,          -- newest COM asset data the run compared against
  warehouse_code text,              -- null = all warehouses
  matched int not null default 0, timing int not null default 0, flagged int not null default 0,
  run_by uuid default auth.uid()
);
create table if not exists public.coolerco_recon_lines (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.coolerco_recon_runs(id) on delete cascade,
  warehouse_code text,
  asset text not null, bar_code text, local_code text,
  case_number text, case_type text,
  cc_event text, cc_at timestamptz, cc_expect text,       -- what CoolerCo did last and what COM should show
  com_location text, com_status text, com_place text,     -- what COM shows
  result text not null check (result in ('matched', 'timing', 'flagged')),
  reason text,
  resolved_at timestamptz, resolved_by uuid, resolution text
);
create index if not exists coolerco_recon_lines_run on public.coolerco_recon_lines (run_id, result);
create index if not exists coolerco_recon_lines_asset on public.coolerco_recon_lines (asset);
create table if not exists public.coolerco_recon_signoffs (
  run_id uuid not null references public.coolerco_recon_runs(id) on delete cascade,
  warehouse_code text not null,
  signed_by uuid not null default auth.uid(), signed_by_label text, signed_at timestamptz not null default now(), note text,
  primary key (run_id, warehouse_code)
);
alter table public.coolerco_recon_runs enable row level security;
alter table public.coolerco_recon_lines enable row level security;
alter table public.coolerco_recon_signoffs enable row level security;
drop policy if exists coolerco_recon_runs_read on public.coolerco_recon_runs;
create policy coolerco_recon_runs_read on public.coolerco_recon_runs for select to authenticated using (public.coolerco_can_see_magnum());
drop policy if exists coolerco_recon_lines_read on public.coolerco_recon_lines;
create policy coolerco_recon_lines_read on public.coolerco_recon_lines for select to authenticated
  using (public.coolerco_can_see_magnum() and (public.coolerco_scope_all() or warehouse_code is null or warehouse_code = any (public.coolerco_my_warehouses())));
drop policy if exists coolerco_recon_signoffs_read on public.coolerco_recon_signoffs;
create policy coolerco_recon_signoffs_read on public.coolerco_recon_signoffs for select to authenticated using (public.coolerco_can_see_magnum());
grant select on public.coolerco_recon_runs, public.coolerco_recon_lines, public.coolerco_recon_signoffs to authenticated;

create or replace function public.coolerco_recon_run(p_kind text default 'manual', p_warehouse text default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run uuid; v_from timestamptz; v_prev uuid;
begin
  -- the schedule runs without a user; people need a warehouse / office role
  if auth.uid() is not null and not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor', 'stock_controller']) then
    raise exception 'Not allowed';
  end if;
  if p_kind not in ('day_end', 'manual') then raise exception 'Unknown kind %', p_kind; end if;
  select r.id, r.run_at into v_prev, v_from from public.coolerco_recon_runs r where r.kind = 'day_end' order by r.run_at desc limit 1;
  v_from := coalesce(v_from, now() - interval '24 hours');

  insert into public.coolerco_recon_runs (kind, window_from, com_data_at, warehouse_code)
  values (p_kind, v_from, (select max(coalesce(last_synced_at, imported_at)) from public.assets_live), nullif(p_warehouse, ''))
  returning id into v_run;

  with steps as (
    select u.asset_ref as ast, u.asset_bucket as bucket, u.notification, u.status as ustatus, u.case_number, u.case_type,
           coalesce(u.done_at, u.exported_at, u.created_at) as at, u.created_at as queued_at, u.warehouse
      from public.coolerco_com_updates u
     where u.asset_ref is not null and u.status <> 'skipped' and coalesce(u.client_code, 'MAGNUM') = 'MAGNUM' and u.created_at > now() - interval '14 days'
    union all
    select u.asset_ref2, u.asset_bucket2, u.notification, u.status, u.case_number, u.case_type,
           coalesce(u.done_at, u.exported_at, u.created_at), u.created_at, u.warehouse
      from public.coolerco_com_updates u
     where u.asset_ref2 is not null and u.status <> 'skipped' and coalesce(u.client_code, 'MAGNUM') = 'MAGNUM' and u.created_at > now() - interval '14 days'
  ),
  ev as (
    select s.ast, 'step' as kind, s.notification as what, s.bucket, s.ustatus, s.case_number, s.case_type, s.at, s.queued_at, s.warehouse, null::text as bay, null::timestamptz as sent_at
      from steps s
    union all
    select p.selected_asset_name, 'picked', 'Picked', null, null, p.case_number, c.case_type, coalesce(p.asset_selected_at, p.updated_at), null, c.warehouse_workshop, null, null
      from public.routing_warehouse_preparation p
      join public.coolerco_com_cases c on p.case_number in (c.local_case, c.com_case)
     where p.selected_asset_name is not null and coalesce(p.asset_selected_at, p.updated_at) > now() - interval '14 days'
    union all
    select l.asset, 'loaded', 'Loaded on the truck', null, null, l.case_number, c.case_type, l.scanned_at, null, c.warehouse_workshop, null, null
      from public.coolerco_field_load_scans l
      join public.coolerco_com_cases c on l.case_number in (c.local_case, c.com_case)
     where l.result = 'ok' and l.asset is not null and l.scanned_at > now() - interval '14 days'
    union all
    select t.asset_name, 'bay_scan', 'Bay scan ' || coalesce(t.bay, '?'), null, null, null, null, t.created_at, null, t.warehouse_name, t.bay, t.com_exported_at
      from public.coolerco_asset_touch t
     where t.asset_name is not null and t.created_at > now() - interval '14 days'
  ),
  carry as (   -- still flagged and not resolved in the last day-end run
    select distinct l.asset from public.coolerco_recon_lines l where l.run_id = v_prev and l.result = 'flagged' and l.resolved_at is null
  ),
  last_ev as (
    select distinct on (e.ast) e.* from ev e
     where e.ast is not null and (e.at >= v_from or e.ast in (select asset from carry))
     order by e.ast, e.at desc, (e.kind = 'step') desc
  ),
  joined as (
    select e.*, a.asset_location, a.asset_status, a.assign_account, a.assign_account_local_code as com_pos, a.bar_code, coalesce(nullif(a.local_code, ''), a.sap_number) as local_code,
           u.name as uat_name, u.asset_status as uat_status, u.uat_account, u.bar_code as uat_bar, u.local_code as uat_local,
           k.pos_local_code as case_pos, k.point_of_sale as case_store
      from last_ev e
      left join public.assets_live a on a.name = e.ast
      left join public.coolerco_uat_assets u on u.name = e.ast and a.name is null
      left join lateral (select x.pos_local_code, x.point_of_sale from public.coolerco_all_cases x
                          where x.case_number in (e.case_number, 'UAT-' || e.case_number) limit 1) k on true
  ),
  judged as (
    select j.*,
           coalesce(j.asset_location, case when j.uat_name is null then null when j.uat_account ilike '%at the store%' then 'Location' else 'Warehouse' end) as com_loc,
           coalesce(j.asset_status, j.uat_status) as com_st,
           coalesce(j.assign_account, j.uat_account) as com_place
      from joined j
  ),
  res as (
    select j.*,
      case
        when j.com_loc is null and j.com_st is null then 'flagged'
        when j.kind = 'step' and j.ustatus in ('to_send', 'exported') then case when j.queued_at < now() - interval '24 hours' then 'flagged' else 'timing' end
        when j.kind = 'step' and j.what in ('SERVICE COMPLETE', 'TO REPAIR') and j.bucket = 'Asset Delivered' then
             case when j.com_loc <> 'Location' then 'flagged'
                  when j.com_pos is not null and j.case_pos is not null and j.com_pos <> j.case_pos then 'flagged' else 'matched' end
        when j.kind = 'step' and j.what in ('SERVICE COMPLETE', 'TO REPAIR') and j.bucket = 'Asset Removed' then
             case when j.com_loc in ('Warehouse', 'Workshop') or j.com_st ilike '%transit%' then 'matched' else 'flagged' end
        when j.kind = 'step' and j.what = 'SERVICE COMPLETE' and j.bucket = 'Asset Repaired' then
             case when j.case_type = 'Repair at Workshop' then case when j.com_st ilike 'ready to work' then 'matched' else 'flagged' end
                  else case when j.com_loc = 'Location' then 'matched' else 'flagged' end end
        when j.kind = 'step' then case when j.com_loc in ('Warehouse', 'Workshop') then 'matched' else 'flagged' end
        when j.kind in ('picked', 'loaded') then case when j.com_loc in ('Warehouse', 'Workshop') then 'timing' else 'flagged' end
        when j.kind = 'bay_scan' then case when public.coolerco_bay_for_status(j.com_st) = j.bay then 'matched'
                                           when j.sent_at is null then 'timing' else 'flagged' end
        else 'matched' end as result
      from judged j
  )
  insert into public.coolerco_recon_lines (run_id, warehouse_code, asset, bar_code, local_code, case_number, case_type, cc_event, cc_at, cc_expect,
                                           com_location, com_status, com_place, result, reason)
  select v_run,
         (select s.warehouse_code from public.coolerco_warehouse_settings s
           where coalesce(r.warehouse, r.com_place, '') ilike s.com_name || '%' order by length(s.com_name) desc limit 1),
         r.ast, coalesce(r.bar_code, r.uat_bar), coalesce(r.local_code, r.uat_local), r.case_number, r.case_type,
         r.what || coalesce(' (' || r.ustatus || ')', ''), r.at,
         case when r.kind = 'step' and r.bucket = 'Asset Delivered' and r.what in ('SERVICE COMPLETE', 'TO REPAIR') then 'At the store ' || coalesce(r.case_store, r.case_pos, '')
              when r.kind = 'step' and r.bucket = 'Asset Removed' then 'Back in the warehouse / workshop'
              when r.kind = 'step' and r.bucket = 'Asset Repaired' then case when r.case_type = 'Repair at Workshop' then 'Ready to Work' else 'At the store' end
              when r.kind in ('picked', 'loaded') then 'In the warehouse until the closure'
              when r.kind = 'bay_scan' then 'Bay ' || r.bay
              else 'In the warehouse' end,
         r.com_loc, r.com_st, r.com_place, r.result,
         case
           when r.com_loc is null and r.com_st is null then 'Not in the COM download'
           when r.result = 'timing' and r.kind = 'step' then r.what || case when r.ustatus = 'to_send' then ' still to send' else ' sent, not yet Done in COM' end
           when r.result = 'flagged' and r.kind = 'step' and r.ustatus in ('to_send', 'exported') then 'Stuck: ' || r.what || ' not Done in COM after a day'
           when r.result = 'timing' and r.kind in ('picked', 'loaded') then 'On its way - the closure is not sent yet'
           when r.result = 'timing' and r.kind = 'bay_scan' then 'Bay scan not yet sent to COM (Asset Touch)'
           when r.result = 'flagged' and r.kind = 'bay_scan' then 'Scanned in ' || r.bay || ', COM says ' || coalesce(r.com_st, '?')
           when r.result = 'flagged' and r.kind in ('picked', 'loaded') then 'Picked / loaded, but COM already shows it at ' || coalesce(r.com_place, r.com_loc)
           when r.result = 'flagged' and r.com_pos is not null and r.case_pos is not null and r.com_pos <> r.case_pos then 'COM shows it at another store (' || r.com_pos || ')'
           when r.result = 'flagged' then 'COM shows ' || coalesce(r.com_loc, '?') || ' / ' || coalesce(r.com_st, '?')
           else null end
    from res r;

  update public.coolerco_recon_runs x set
         matched = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'matched'),
         timing  = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'timing'),
         flagged = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'flagged')
   where x.id = v_run;
  if nullif(p_warehouse, '') is not null then
    delete from public.coolerco_recon_lines l where l.run_id = v_run and coalesce(l.warehouse_code, '') <> p_warehouse;
    update public.coolerco_recon_runs x set
           matched = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'matched'),
           timing  = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'timing'),
           flagged = (select count(*) from public.coolerco_recon_lines l where l.run_id = v_run and l.result = 'flagged')
     where x.id = v_run;
  end if;
  return v_run;
end $$;
grant execute on function public.coolerco_recon_run(text, text) to authenticated;

create or replace function public.coolerco_recon_resolve(p_line uuid, p_note text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor', 'stock_controller']) then raise exception 'Not allowed'; end if;
  if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Say what was done'; end if;
  update public.coolerco_recon_lines set resolved_at = now(), resolved_by = auth.uid(), resolution = left(trim(p_note), 500)
   where id = p_line and result = 'flagged' and resolved_at is null;
  return found;
end $$;
grant execute on function public.coolerco_recon_resolve(uuid, text) to authenticated;

create or replace function public.coolerco_recon_signoff(p_run uuid, p_warehouse text, p_note text default null)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor']) then raise exception 'Not allowed'; end if;
  insert into public.coolerco_recon_signoffs (run_id, warehouse_code, signed_by_label, note)
  values (p_run, p_warehouse, coalesce(auth.jwt() ->> 'email', 'user'), nullif(trim(coalesce(p_note, '')), ''))
  on conflict (run_id, warehouse_code) do update set signed_by = auth.uid(), signed_by_label = excluded.signed_by_label, signed_at = now(), note = excluded.note;
  return true;
end $$;
grant execute on function public.coolerco_recon_signoff(uuid, text, text) to authenticated;

-- day end: 19:30 UTC = 21:30 SA, after the 21:00 COM download
select cron.unschedule('coolerco_recon_day_end') where exists (select 1 from cron.job where jobname = 'coolerco_recon_day_end');
select cron.schedule('coolerco_recon_day_end', '30 19 * * *', $c$select public.coolerco_recon_run('day_end')$c$);

select 'coolerco_085 applied' as result;
