-- =====================================================================
-- CoolerCo-Ops script 072 - supervisor closes a COM (Magnum) case in CoolerCo
-- Wanda 3 Dec 2026: "the supervisor must be able to close the case on the
-- CoolerCo app - thus it also creates the notification".
--
-- Same outcomes and rules as the driver's job card. CoolerCo never changes
-- COM itself: the close puts the COM notification (SERVICE COMPLETE, TO REPAIR,
-- SERVICE DENIED/REFUSED, LOCATION CLOSED, ...) on the COM upload queue
-- (coolerco_com_updates), with the supervisor's COM user, plus the expected
-- cooler moves. The usual upload order still applies (WPT, case update,
-- ASSET PICKED first).
--
--   coolerco_com_close_options(case)  what the supervisor may choose
--   coolerco_com_office_close(case, result, why, note, delivered, removed, at, repair)
-- Works for real COM cases (cases) and the COM UAT test copies (UAT-CAS-...).
-- Rollback: coolerco_072_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================

-- find a COM case by its COM number or its CoolerCo (UAT) number
create or replace function public.coolerco_com_case_find(p_case text)
returns table (com_case text, local_case text, case_type text, warehouse text, status_reason text, is_open boolean,
               asset_delivered text, asset_removed text, asset_repaired text, requested_model text)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.com_case, c.local_case, c.case_type, c.warehouse_workshop, a.status_reason, coalesce(a.is_open, true),
         c.asset_delivered, c.asset_removed, coalesce(c.asset_repaired, c.mapped_asset), a.requested_product_base
    from public.coolerco_com_cases c
    left join public.coolerco_all_cases a on a.case_number = c.local_case
   where upper(trim(p_case)) in (upper(c.com_case), upper(c.local_case))
   order by (c.local_case = c.com_case)   -- a UAT copy wins over a same-number real case
   limit 1;
$$;

-- a cooler number (AST no., barcode, local code, serial) -> AST no. (assets_live + COM UAT coolers)
create or replace function public.coolerco_com_asset_name(p_code text)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v text; c text := nullif(upper(trim(coalesce(p_code, ''))), '');
begin
  if c is null then return null; end if;
  select a.name into v from public.assets_live a
   where upper(a.name) = c or a.bar_code = c or upper(a.local_code) = c or upper(a.serial_number) = c limit 1;
  if v is null and to_regclass('public.coolerco_uat_assets') is not null then
    execute 'select name from public.coolerco_uat_assets where upper(name) = $1 limit 1' into v using c;   -- UAT coolers have only the AST no.
  end if;
  return v;
exception when others then
  return null;
end $$;

create or replace function public.coolerco_com_close_options(p_case text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k record; v_out jsonb := '[]'; r public.coolerco_case_rules; f record; rt record; v_pick text; v_sent jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('error', 'sign_in'); end if;
  if not public.coolerco_can_see_magnum() then return jsonb_build_object('error', 'not_found'); end if;
  select * into k from public.coolerco_com_case_find(p_case);
  if k.com_case is null then return jsonb_build_object('error', 'not_found'); end if;

  select x.route_id as id, x.route_number, x.route_date into rt from public.coolerco_case_on_route(k.local_case) x;
  if rt.id is null then select x.route_id as id, x.route_number, x.route_date into rt from public.coolerco_case_on_route(k.com_case) x; end if;
  select coalesce(p.selected_asset_name, p.selected_bar_code) into v_pick from public.routing_warehouse_preparation p
   where p.case_number in (k.com_case, k.local_case) and coalesce(p.selected_asset_name, p.selected_bar_code) is not null
   order by p.asset_selected_at desc nulls last limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('notification', u.notification, 'status', u.status, 'source', u.source, 'at', u.created_at)
                            order by u.created_at), '[]')
    into v_sent from public.coolerco_com_updates u where u.case_number = k.com_case and u.status <> 'skipped';

  -- done: the "completed" rule of this case type (SERVICE COMPLETE / TO REPAIR)
  select * into r from public.coolerco_case_rules x where x.active and x.allowed and x.case_type = k.case_type
     and x.event = 'completed' and x.client_code in ('MAGNUM', '*') and x.notification is not null
   order by (x.client_code = '*') limit 1;
  if r.id is not null then
    v_out := v_out || jsonb_build_object('key', 'completed', 'kind', 'done', 'label', 'Completed',
               'notification', r.notification, 'status', 'COM: ' || r.notification,
               'sent', v_sent @> jsonb_build_array(jsonb_build_object('notification', r.notification)));
  end if;
  -- not done: job-card reasons that give a COM notification for this case type
  for f in select fr.code, fr.label, fr.needs_note, coalesce(ec.event, 'other') ev
             from public.coolerco_field_reasons fr left join public.coolerco_event_codes ec on ec.code = fr.code
            where fr.active order by fr.sort_order loop
    select * into r from public.coolerco_case_rules x where x.active and x.allowed and x.case_type = k.case_type
       and x.event = f.ev and x.client_code in ('MAGNUM', '*') and x.notification is not null
     order by (x.client_code = '*') limit 1;
    if r.id is null then continue; end if;
    v_out := v_out || jsonb_build_object('key', f.code, 'kind', 'not_done', 'label', f.label, 'needs_note', f.needs_note,
               'event', f.ev, 'notification', r.notification, 'status', 'COM: ' || r.notification,
               'sent', v_sent @> jsonb_build_array(jsonb_build_object('notification', r.notification)));
  end loop;

  return jsonb_build_object(
    'com', true, 'case', k.local_case, 'com_case', k.com_case, 'case_type', k.case_type, 'status', k.status_reason,
    'open', k.is_open, 'can_close', k.is_open and public.coolerco_can_office_close(), 'can_cancel', false,
    'on_route', case when rt.id is null then null else jsonb_build_object('route', rt.route_number, 'date', rt.route_date) end,
    'asset_delivered', coalesce(k.asset_delivered, v_pick), 'asset_removed', k.asset_removed, 'asset_repaired', k.asset_repaired,
    'picked', v_pick, 'requested_model', k.requested_model,
    'needs_delivered', k.case_type in ('Deliver an Asset', 'Replacement of Asset'),
    'needs_removed', k.case_type in ('Removal of Asset', 'Replacement of Asset'),
    'needs_repair', k.case_type in ('Repair at Shopper POS', 'Repair at Workshop'),
    'com_lines', v_sent, 'outcomes', v_out);
end $$;

create or replace function public.coolerco_com_office_close(p_case text, p_result text, p_why text, p_note text default null,
  p_delivered text default null, p_removed text default null, p_at timestamptz default null, p_repair text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare k record; r public.coolerco_case_rules; v_event text; v_label text; v_need boolean; v_by text := coalesce(auth.jwt() ->> 'email', 'user');
        v_deliv text; v_rem text; v_notes text; v_res jsonb; rt record; v_user text; v_line record;
begin
  if auth.uid() is null then return jsonb_build_object('error', 'sign_in'); end if;
  if not public.coolerco_can_office_close() or not public.coolerco_can_see_magnum() then return jsonb_build_object('error', 'not_allowed'); end if;
  if nullif(trim(coalesce(p_why, '')), '') is null then return jsonb_build_object('error', 'why_required'); end if;
  if p_at is not null and p_at > now() + interval '5 minutes' then return jsonb_build_object('error', 'future_time'); end if;
  select * into k from public.coolerco_com_case_find(p_case);
  if k.com_case is null then return jsonb_build_object('error', 'not_found'); end if;
  if not k.is_open then return jsonb_build_object('error', 'already_closed', 'status', k.status_reason); end if;

  if p_result = 'completed' then
    v_event := 'completed'; v_label := 'Completed';
  else
    select fr.label, fr.needs_note, coalesce(ec.event, 'other') into v_label, v_need, v_event
      from public.coolerco_field_reasons fr left join public.coolerco_event_codes ec on ec.code = fr.code
     where fr.code = p_result and fr.active;
    if v_label is null then return jsonb_build_object('error', 'bad_result'); end if;
    if v_need and nullif(trim(coalesce(p_note, '')), '') is null then return jsonb_build_object('error', 'note_required'); end if;
  end if;
  select * into r from public.coolerco_case_rules x where x.active and x.case_type = k.case_type and x.event = v_event
     and x.client_code in ('MAGNUM', '*') and x.notification is not null order by (x.client_code = '*') limit 1;
  if r.id is null or not r.allowed then return jsonb_build_object('error', 'refused'); end if;
  if exists (select 1 from public.coolerco_com_updates u where u.case_number = k.com_case and u.notification = r.notification and u.status <> 'skipped') then
    return jsonb_build_object('error', 'already_sent', 'notification', r.notification);
  end if;

  -- coolers: delivered = typed, else the picked one, else the case's; removed = typed, else the case's
  if v_event = 'completed' and k.case_type in ('Deliver an Asset', 'Replacement of Asset') then
    v_deliv := nullif(trim(coalesce(p_delivered, '')), '');
    if v_deliv is null then
      select coalesce(p.selected_asset_name, p.selected_bar_code) into v_deliv from public.routing_warehouse_preparation p
       where p.case_number in (k.com_case, k.local_case) and coalesce(p.selected_asset_name, p.selected_bar_code) is not null
       order by p.asset_selected_at desc nulls last limit 1;
    end if;
    v_deliv := coalesce(v_deliv, k.asset_delivered);
    if v_deliv is null then return jsonb_build_object('error', 'delivered_required'); end if;
    v_deliv := coalesce(public.coolerco_com_asset_name(v_deliv), case when upper(v_deliv) like 'AST%' then upper(v_deliv) end);
    if v_deliv is null then return jsonb_build_object('error', 'asset_not_found', 'asset', p_delivered); end if;
  end if;
  if v_event = 'completed' and k.case_type in ('Removal of Asset', 'Replacement of Asset') then
    v_rem := coalesce(nullif(trim(coalesce(p_removed, '')), ''), k.asset_removed);
    if v_rem is null then return jsonb_build_object('error', 'removed_required'); end if;
    v_rem := coalesce(public.coolerco_com_asset_name(v_rem), case when upper(v_rem) like 'AST%' then upper(v_rem) end);
    if v_rem is null then return jsonb_build_object('error', 'removed_not_found', 'asset', p_removed); end if;
  end if;
  if v_event = 'completed' and k.case_type in ('Repair at Shopper POS', 'Repair at Workshop')
     and nullif(trim(coalesce(p_repair, '')), '') is null
     and not exists (select 1 from public.coolerco_com_case_repairs x where x.case_number = k.com_case and x.status <> 'skipped') then
    return jsonb_build_object('error', 'repair_required');
  end if;

  select x.route_id as id into rt from public.coolerco_case_on_route(k.local_case) x;
  v_notes := 'Closed by the office (' || v_by || '): ' || v_label || ' - why: ' || trim(p_why)
             || coalesce(' - ' || nullif(left(trim(coalesce(p_note, '')), 500), ''), '');

  -- repair line first (COM: Case Repair before SERVICE COMPLETE)
  if nullif(trim(coalesce(p_repair, '')), '') is not null and v_event = 'completed' then
    insert into public.coolerco_com_case_repairs (case_number, case_type, client_code, warehouse, repair_name, quantity, notes, asset_ref,
                                                  source, created_by, notified_by_portal_user)
    values (k.com_case, k.case_type, 'MAGNUM', k.warehouse, left(trim(p_repair), 200), 1, v_notes, k.asset_repaired,
            'office', auth.uid(), public.coolerco_com_user_for(auth.uid(), k.case_type, k.warehouse, null));
  end if;

  v_res := public.coolerco_case_apply_event(k.local_case, v_event, 'office', null,
             jsonb_strip_nulls(jsonb_build_object('delivered', v_deliv, 'removed', v_rem, 'route_id', rt.id)),
             coalesce(p_at, now()), left(v_notes, 1000), null, null, public.coolerco_is_planner());
  if v_res ? 'needs_approval' then return jsonb_build_object('error', 'needs_supervisor') || v_res; end if;
  if v_res ? 'refused' then return jsonb_build_object('error', 'refused') || v_res; end if;
  if v_res ? 'skipped' then return jsonb_build_object('error', 'skipped') || v_res; end if;

  -- the line goes out with the supervisor's COM user (office user, else the warehouse default)
  v_user := public.coolerco_com_user_for(auth.uid(), k.case_type, k.warehouse, null);
  update public.coolerco_com_updates u set created_by = auth.uid(), notified_by_portal_user = coalesce(v_user, u.notified_by_portal_user)
   where u.case_number = k.com_case and u.notification = r.notification and u.source = 'office' and u.status = 'to_send';
  select u.id, u.notification, u.status, u.notified_by_portal_user into v_line from public.coolerco_com_updates u
   where u.case_number = k.com_case and u.notification = r.notification and u.status <> 'skipped' limit 1;

  insert into public.coolerco_case_events (case_number, event_type, from_status, to_status, reason_code, notes, actor_type, actor_user_id, actor_label)
  values (k.local_case, 'office_close', k.status_reason, k.status_reason, p_result, left(v_notes || ' - COM: ' || r.notification, 1000), 'user', auth.uid(), v_by);

  return jsonb_build_object('ok', true, 'com', true, 'case', k.local_case, 'com_case', k.com_case, 'event', v_event,
                            'notification', r.notification, 'com_user', v_line.notified_by_portal_user, 'line_status', v_line.status,
                            'delivered', v_deliv, 'removed', v_rem, 'engine', v_res);
end $$;

revoke all on function public.coolerco_com_case_find(text) from public, anon;
revoke all on function public.coolerco_com_asset_name(text) from public, anon;
revoke all on function public.coolerco_com_close_options(text) from public, anon;
revoke all on function public.coolerco_com_office_close(text, text, text, text, text, text, timestamptz, text) from public, anon;
grant execute on function public.coolerco_com_case_find(text) to authenticated;
grant execute on function public.coolerco_com_asset_name(text) to authenticated;
grant execute on function public.coolerco_com_close_options(text) to authenticated;
grant execute on function public.coolerco_com_office_close(text, text, text, text, text, text, timestamptz, text) to authenticated;

select count(*) as functions_072 from pg_proc
 where proname in ('coolerco_com_case_find', 'coolerco_com_asset_name', 'coolerco_com_close_options', 'coolerco_com_office_close');
