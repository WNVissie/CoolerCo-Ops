-- =====================================================================
-- 078  Router To on its own for cases with nothing to pick (Removal, Repair at Shopper POS, ...)
-- Wanda 7 Dec 2026 (COM UAT test, CAS-160273 Removal + CAS-160295 Repair at Shopper POS):
--   The case-update line "Router To / Routed On" (ROUTE TO INFORMATION) waited for the picking on EVERY case type.
--   Only a Deliver / Replacement has a cooler to pick, so on a Removal or Repair it waited forever.
-- Change: coolerco_com_export_rows - that wait now applies to Deliver an Asset and Replacement of Asset only.
--   Other case types: Router To goes in the case update file by itself (Asset Delivered stays empty).
--   Everything else is the same as script 076.
-- Old definition saved in coolerco_fn_backup (script '078'). Rollback: coolerco_078_rollback.sql (= 076 version).
-- Plain ASCII. Safe to run twice. No table changes.
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '078', 'coolerco_com_export_rows', pg_get_functiondef('public.coolerco_com_export_rows(text, text)'::regprocedure), now()
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '078' and b.fn = 'coolerco_com_export_rows');

create or replace function public.coolerco_com_export_rows(p_kind text, p_warehouse text default null)
returns table(id uuid, file text, case_number text, case_type text, notification text, notification_code text, service_at timestamptz, notes text,
              latitude double precision, longitude double precision, warehouse text, source text, asset_ref text, asset_ref_type text, asset_bucket text,
              asset_ref2 text, asset_ref2_type text, asset_bucket2 text, routed_to text, route_number text, notified_by_portal_user text, com_status text,
              fault_code text, fault_name text, repair_code text, repair_name text, quantity numeric, ready boolean, hold_reason text)
language plpgsql stable security definer set search_path = public, pg_temp as $function$
declare v_wh text := case when p_warehouse is null or p_warehouse = '' then null
                          else coalesce((select com_name from public.coolerco_warehouse_settings where warehouse_code = p_warehouse), p_warehouse) end;
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor', 'supplier']) then raise exception 'Not allowed'; end if;
  if p_kind not in ('routing', 'routing_picking', 'daily', 'workshop') then raise exception 'Unknown upload %', p_kind; end if;
  return query
  with q as (
    select u.*, 'notification'::text f from public.coolerco_com_updates u
     where u.status = 'to_send' and coalesce(u.client_code, 'MAGNUM') = 'MAGNUM'
       and (v_wh is null or u.warehouse = v_wh)
       and u.notification <> 'ROUTE TO INFORMATION'
       and case p_kind
             when 'routing' then u.notification = 'WITHIN PROPOSED TIME' and not public.coolerco_is_workshop_case(u.case_type)
             when 'routing_picking' then u.notification ~ '^ASSET PICKED' and not public.coolerco_is_workshop_case(u.case_type)
             when 'daily' then u.notification <> 'WITHIN PROPOSED TIME' and u.notification !~ '^ASSET PICKED' and not public.coolerco_is_workshop_case(u.case_type)
             else public.coolerco_is_workshop_case(u.case_type) end
    union all
    -- case update ("CoolerCo - Picking update" view): Asset Delivered from the pick + Portal User Router To / Routed On
    select u.*, 'case_update' from public.coolerco_com_updates u
     where p_kind = 'routing_picking' and u.status = 'to_send'
       and coalesce(u.client_code, 'MAGNUM') = 'MAGNUM' and (v_wh is null or u.warehouse = v_wh)
       and not public.coolerco_is_workshop_case(u.case_type)
       and ((u.notification ~ '^ASSET PICKED' and u.case_update_status is null)
            or (u.notification = 'ROUTE TO INFORMATION'
                and coalesce((select c.com_send_routing from public.coolerco_clients c where c.code = 'MAGNUM'), true)))
  ),
  base as (
    select q.*, cs.status_reason com_status,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and (x.status = 'exported' or x.case_update_status = 'exported')) case_waiting,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and x.notification ~ '^ASSET PICKED' and x.status = 'to_send' and x.case_update_status is null) pick_waiting,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and x.notification ~ '^ASSET PICKED' and x.status = 'done') pick_done,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and x.notification ~ '^ASSET PICKED' and x.case_update_status = 'done') cu_done,
           exists (select 1 from public.coolerco_com_case_repairs x where x.case_number = q.case_number and x.status = 'exported') rep_waiting,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and x.notification = 'WITHIN PROPOSED TIME' and x.status = 'done') wpt_done,
           exists (select 1 from public.coolerco_com_updates x where x.case_number = q.case_number and x.notification = 'WITHIN PROPOSED TIME' and x.status in ('to_send', 'exported')) wpt_open,
           exists (select 1 from public.coolerco_com_case_repairs x where x.case_number = q.case_number and x.status = 'done') rep_done,
           exists (select 1 from public.coolerco_com_case_repairs x where x.case_number = q.case_number and x.status in ('to_send', 'exported')) rep_open
      from q left join lateral (select status_reason from public.coolerco_com_cases cc where cc.com_case = q.case_number limit 1) cs on true
  ),
  judged as (
    select b.*,
      case
        when b.case_waiting or b.rep_waiting then 'waits for the exported step to be Done in COM'
        when b.notification <> 'WITHIN PROPOSED TIME' and not b.wpt_done and (b.wpt_open or coalesce(b.com_status, '') not in ('In Service'))
             then 'waits for WITHIN PROPOSED TIME to be Done in COM'
        when b.com_status in ('Solved', 'Not Solved', 'Canceled', 'Cancelled') then 'case already ' || b.com_status || ' in COM'
        when b.f = 'case_update' and b.notification = 'ROUTE TO INFORMATION' and not b.pick_waiting
             and b.case_type in ('Deliver an Asset', 'Replacement of Asset') then 'waits for the picking - Router To goes to COM together with the picked asset'
        when b.f = 'notification' and b.notification ~ '^ASSET PICKED' and coalesce(b.case_update_status, '') <> 'done'
             then 'waits for the case update (Router To + Asset Delivered) to be Done in COM - COM refuses ASSET PICKED before the asset is on the case'
        when b.f = 'notification' and b.case_type in ('Deliver an Asset', 'Replacement of Asset') and not (b.pick_done or b.cu_done)
             and b.notification !~ '^ASSET PICKED' and b.notification not in ('WITHIN PROPOSED TIME', 'OUT OF STOCK')
             then 'waits for the case update (Asset Delivered on the COM case) to be Done in COM - COM refuses a closure without the cooler on the case'
        when b.com_status in ('Error', 'Further Action Required', 'Action Required', 'Waiting') then 'COM case is ' || b.com_status || ' - only Magnum can action it'
        when b.notification = 'SERVICE COMPLETE' and b.case_type in ('Repair at Workshop', 'Repair at Shopper POS') and b.rep_open then 'the repairs go first (Case Repair file)'
        when b.notification = 'SERVICE COMPLETE' and b.case_type in ('Repair at Workshop', 'Repair at Shopper POS') and not b.rep_done then 'add the repair first - COM needs repairs before SERVICE COMPLETE'
      end hold
      from base b
  ),
  firsts as (   -- one notification per case per file: the earliest step in COM's process order
    select j.*, row_number() over (partition by j.case_number, j.f order by (j.hold is not null), public.coolerco_com_step_rank(j.notification), j.service_at) rn
      from judged j
  )
  select f.id, f.f, f.case_number, f.case_type, f.notification, f.notification_code, f.service_at, f.notes, f.latitude, f.longitude, f.warehouse, f.source,
         coalesce(f.asset_ref, case when f.f = 'case_update' then public.coolerco_com_picked_asset(f.case_number) end),
         f.asset_ref_type, f.asset_bucket, f.asset_ref2, f.asset_ref2_type, f.asset_bucket2, f.routed_to, f.route_number, f.notified_by_portal_user, f.com_status,
         null::text, null::text, null::text, null::text, null::numeric,
         f.hold is null and (f.rn = 1 or f.f = 'case_update'),
         coalesce(f.hold, case when f.rn > 1 and f.f <> 'case_update' then 'waits for the earlier step of this case' end)
    from firsts f
  union all
  select r.id, 'repair', r.case_number, r.case_type, 'CASE REPAIR', null, r.created_at, r.notes, null, null, r.warehouse, r.source,
         r.asset_ref, 'Global Code', 'Asset Repaired', null, null, null, null, null, r.notified_by_portal_user, cs.status_reason,
         r.fault_code, r.fault_name, r.repair_code, r.repair_name, r.quantity,
         h.hold is null,
         h.hold
    from public.coolerco_com_case_repairs r
    left join lateral (select status_reason from public.coolerco_com_cases cc where cc.com_case = r.case_number limit 1) cs on true
    cross join lateral (select case
        when exists (select 1 from public.coolerco_com_updates x where x.case_number = r.case_number and x.status = 'exported') then 'waits for the exported step to be Done in COM'
        when coalesce(cs.status_reason, '') not in ('In Service', 'In Progress') then 'COM case is ' || coalesce(cs.status_reason, 'not found') || ' - repairs go on In Progress / In Service cases'
        when coalesce(r.repair_code, '') = '' and coalesce(r.repair_name, '') = '' then 'choose the repair'
      end hold) h
   where p_kind in ('workshop', 'daily') and r.status = 'to_send' and coalesce(r.client_code, 'MAGNUM') = 'MAGNUM'
     and (v_wh is null or r.warehouse = v_wh)
     and (p_kind = 'workshop') = public.coolerco_is_workshop_case(r.case_type)
   order by 3, 2;
end $function$;

select 'coolerco_078 applied' as result;
