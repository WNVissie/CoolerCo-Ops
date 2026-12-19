-- =====================================================================
-- 090  Duplicate workshop cases: count only the open ones, and queue a COM cancel
-- Wanda 19 Dec 2026: "ensure that when we are in production that it counts only the
-- open workshop cases that is a duplicate of a previous workshop - closed and no case
-- inbetween so that i know i only need to address those - and make a notification
-- for that in COM upload so that i can cancel that selection of cases".
--
--   1. coolerco_duplicate_workshop_cases(warehouse)  (read only, signed-in users)
--      An OPEN Repair at Workshop (not Solved / Not Solved / Canceled) whose previous
--      Repair at Workshop on the same asset is Solved, with no other case of any type
--      (COM or CoolerCo) on that asset in between. No date limit. Shows whether a
--      cancel is already on the COM upload queue.
--   2. coolerco_com_queue_duplicate_cancel(cases[], note)
--      Supervisor / office: puts CANCELATION REQUESTED BY USER on the COM upload queue
--      (coolerco_com_updates, source 'duplicate_cancel') for the picked cases. Each case
--      is checked again first: still open, still a duplicate, not already queued.
--      The COM user is the office user's own, else the warehouse's workshop/portal user.
--      The line goes out in the Workshop file on COM uploads. CoolerCo never changes COM.
--   3. The COM-uploads-per-warehouse gate (087) lets 'duplicate_cancel' lines through:
--      the office picks them by hand, whatever the warehouse's field setting is.
-- Needs scripts 021, 058, 063 and 087 first. Old gate saved in coolerco_fn_backup (090).
-- Rollback: coolerco_090_rollback.sql. Plain ASCII. Safe to run twice. TEST first.
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '090', 'coolerco_trg_com_wh_gate', pg_get_functiondef('public.coolerco_trg_com_wh_gate()'::regprocedure), now()
 where not exists (select 1 from public.coolerco_fn_backup b where b.script = '090' and b.fn = 'coolerco_trg_com_wh_gate');

create or replace function public.coolerco_duplicate_workshop_cases(p_warehouse text default null)
returns table (asset text, bar_code text, local_code text, product_base text, asset_status text, warehouse text,
               first_case text, first_created timestamptz, first_closed timestamptz,
               case_number text, case_created timestamptz, case_status text, days_after_closure int,
               queued_status text, queued_at timestamptz)
language sql stable security invoker set search_path = public, pg_temp as $$
  with rw as (
    select c.case_number, coalesce(c.asset_repaired, c.mapped_asset) as asset, c.status_reason, c.created_on,
           c.service_closure_date, c.warehouse_workshop
      from public.cases c
     where c.case_type = 'Repair at Workshop' and coalesce(c.asset_repaired, c.mapped_asset) is not null
  ), pairs as (
    select b.asset, b.warehouse_workshop, a.case_number as first_case, a.created_on as first_created,
           a.service_closure_date as first_closed, a.status_reason as first_status,
           b.case_number as second_case, b.created_on as second_created, b.status_reason as second_status
      from rw b
      join lateral (select * from rw a where a.asset = b.asset and a.created_on < b.created_on
                     order by a.created_on desc limit 1) a on true
     where coalesce(b.status_reason, '') not in ('Solved', 'Not Solved', 'Canceled', 'Cancelled')
       and (p_warehouse is null or b.warehouse_workshop = p_warehouse
            or b.warehouse_workshop = regexp_replace(p_warehouse, ' (WH|WS)$', ''))
  )
  select p.asset, al.bar_code, al.local_code, al.product_base, al.asset_status, p.warehouse_workshop,
         p.first_case, p.first_created, p.first_closed,
         p.second_case, p.second_created, p.second_status,
         case when p.first_closed is not null then floor(extract(epoch from p.second_created - p.first_closed) / 86400)::int end,
         q.status, q.created_at
    from pairs p
    left join public.assets_live al on al.name = p.asset
    left join lateral (select u.status, u.created_at from public.coolerco_com_updates u
                        where u.case_number = p.second_case and u.notification = 'CANCELATION REQUESTED BY USER' and u.status <> 'skipped'
                        order by u.created_at desc limit 1) q on true
   where p.first_status = 'Solved'
     and not exists (
       select 1 from public.cases o
        where o.case_number not in (p.first_case, p.second_case)
          and p.asset in (o.asset_repaired, o.asset_removed, o.asset_delivered, o.mapped_asset)
          and o.created_on > p.first_created and o.created_on < p.second_created)
     and not exists (
       select 1 from public.coolerco_cases k
        where p.asset in (k.asset_repaired, k.asset_removed, k.asset_delivered, k.mapped_asset)
          and k.created_on > p.first_created and k.created_on < p.second_created)
   order by p.warehouse_workshop, p.second_created;
$$;
revoke all on function public.coolerco_duplicate_workshop_cases(text) from public, anon;
grant execute on function public.coolerco_duplicate_workshop_cases(text) to authenticated;

create or replace function public.coolerco_com_queue_duplicate_cancel(p_cases text[], p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_case text; d record; v_wh text; v_notes text; v_id uuid; v_n int := 0;
        v_skip jsonb := '[]'::jsonb; v_done jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('error', 'sign_in'); end if;
  if not public.coolerco_can_office_close() or not public.coolerco_can_see_magnum() then return jsonb_build_object('error', 'not_allowed'); end if;
  if coalesce(cardinality(p_cases), 0) = 0 then return jsonb_build_object('error', 'no_cases'); end if;
  if cardinality(p_cases) > 500 then return jsonb_build_object('error', 'too_many', 'max', 500); end if;
  foreach v_case in array p_cases loop
    v_case := upper(trim(v_case));
    select * into d from public.coolerco_duplicate_workshop_cases(null) x where x.case_number = v_case;
    if d.case_number is null then
      v_skip := v_skip || jsonb_build_object('case', v_case, 'why', 'not an open duplicate any more');
      continue;
    end if;
    if d.queued_status is not null then
      v_skip := v_skip || jsonb_build_object('case', v_case, 'why', 'cancel already ' || d.queued_status);
      continue;
    end if;
    v_wh := regexp_replace(coalesce(d.warehouse, ''), ' (WH|WS)$', '');
    v_notes := 'Duplicate Repair at Workshop. Previous Repair at Workshop ' || d.first_case || ' on this asset was solved '
               || coalesce(to_char(d.first_closed at time zone 'Africa/Johannesburg', 'YYYY-MM-DD HH24:MI'), 'earlier')
               || ', with no case in between.' || coalesce(' ' || nullif(left(trim(coalesce(p_note, '')), 500), ''), '');
    v_id := null;
    insert into public.coolerco_com_updates (case_number, case_type, client_code, event, notification, service_at, notes,
                                             warehouse, source, status, created_by, notified_by_portal_user)
    values (v_case, 'Repair at Workshop', 'MAGNUM', 'cancelled', 'CANCELATION REQUESTED BY USER', now(), left(v_notes, 1000),
            nullif(v_wh, ''), 'duplicate_cancel', 'to_send', auth.uid(),
            public.coolerco_com_user_for(auth.uid(), 'Repair at Workshop', nullif(v_wh, ''), null))
    returning id into v_id;
    if v_id is null then
      v_skip := v_skip || jsonb_build_object('case', v_case, 'why', 'not queued');
    else
      v_n := v_n + 1;
      v_done := v_done || jsonb_build_object('case', v_case, 'warehouse', v_wh);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'queued', v_n, 'cases', v_done, 'skipped', v_skip);
end $$;
revoke all on function public.coolerco_com_queue_duplicate_cancel(text[], text) from public, anon;
grant execute on function public.coolerco_com_queue_duplicate_cancel(text[], text) to authenticated;

-- 087 gate, plus: duplicate cancels picked by the office always go on the queue
create or replace function public.coolerco_trg_com_wh_gate()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_level text;
begin
  if coalesce(new.client_code, 'MAGNUM') <> 'MAGNUM' then return new; end if;
  if new.source = 'duplicate_cancel' then return new; end if;
  v_level := public.coolerco_com_wh_level(new.warehouse, new.case_number);
  if v_level = 'all' or (v_level = 'routing' and public.coolerco_com_routing_step(new.notification)) then return new; end if;
  begin
    insert into public.coolerco_engine_log (case_number, event, source, result)
    values (new.case_number, 'com_switch_off', tg_table_name,
            jsonb_build_object('skipped', coalesce(new.notification, 'CASE REPAIR'), 'warehouse', new.warehouse, 'level', v_level,
                               'why', case v_level when 'routing' then 'This warehouse sends routing and picking only; the case is closed in COM'
                                                   else 'COM uploads are switched off for this warehouse' end));
  exception when others then null;
  end;
  return null;
end $$;

select 'coolerco_090 applied' as result;
