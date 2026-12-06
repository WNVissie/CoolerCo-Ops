-- =====================================================================
-- 077  COM uploads switch per warehouse (pilot one warehouse first)
-- Wanda 6 Dec 2026: Tiger may go live on production straight away while the Magnum COM part
-- runs as a pilot in one warehouse. Without a switch, every Magnum warehouse would start
-- queueing COM lines (WPT, closures, repairs) as soon as the scripts are on production.
-- Changes:
--   1. coolerco_warehouse_settings.com_uploads_on (default OFF). On the first run the warehouses
--      that already have COM lines queued are switched ON (TEST: RTMA Gauteng), so TEST keeps working;
--      on production nothing has lines yet, so every warehouse starts OFF.
--   2. coolerco_com_wh_on(warehouse, case): true when that warehouse's switch is on. The warehouse
--      comes from the line, else from the COM case (warehouse_workshop). A line whose warehouse
--      cannot be found is let through (as before), so nothing is lost silently by mistake.
--   3. BEFORE INSERT trigger on coolerco_com_updates and coolerco_com_case_repairs (Magnum only):
--      a line for a warehouse that is switched off is not queued; the skip is written to
--      coolerco_engine_log (event com_switch_off). Lines already queued are not touched.
--   4. coolerco_com_users() returns uploads_on per warehouse; coolerco_com_user_set('wh_uploads', code, 'true'|'false')
--      (system_admin / administrator only) switches it. Screen: COM updates -> COM users.
-- Old definitions saved in coolerco_fn_backup (script '077'). Rollback: coolerco_077_rollback.sql.
-- Plain ASCII. Safe to run twice (the first-run switch-on happens only when the column is new).
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '077', x.fn, x.def, now()
from (
  select 'coolerco_com_users' as fn, pg_get_functiondef('public.coolerco_com_users()'::regprocedure) as def
  union all select 'coolerco_com_user_set', pg_get_functiondef('public.coolerco_com_user_set(text, text, text)'::regprocedure)
) x
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '077' and b.fn = x.fn);

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'coolerco_warehouse_settings' and column_name = 'com_uploads_on') then
    alter table public.coolerco_warehouse_settings add column com_uploads_on boolean not null default false;
    update public.coolerco_warehouse_settings s set com_uploads_on = true
     where exists (select 1 from public.coolerco_com_updates u where u.warehouse in (s.com_name, s.warehouse_code));
  end if;
end $$;

create or replace function public.coolerco_com_wh_on(p_wh text, p_case text default null)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  with w as (
    select coalesce(nullif(p_wh, ''),
                    (select c.warehouse_workshop from public.coolerco_com_cases c where c.com_case = p_case and c.warehouse_workshop is not null limit 1)) as wh
  )
  select case
    when (select wh from w) is null then true
    when not exists (select 1 from public.coolerco_warehouse_settings s, w where w.wh in (s.com_name, s.warehouse_code)) then true
    else exists (select 1 from public.coolerco_warehouse_settings s, w where w.wh in (s.com_name, s.warehouse_code) and s.com_uploads_on)
  end
$$;
revoke all on function public.coolerco_com_wh_on(text, text) from public, anon;
grant execute on function public.coolerco_com_wh_on(text, text) to authenticated;

create or replace function public.coolerco_trg_com_wh_gate()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(new.client_code, 'MAGNUM') = 'MAGNUM' and not public.coolerco_com_wh_on(new.warehouse, new.case_number) then
    begin
      insert into public.coolerco_engine_log (case_number, event, source, result)
      values (new.case_number, 'com_switch_off', tg_table_name,
              jsonb_build_object('skipped', coalesce(new.notification, 'CASE REPAIR'), 'warehouse', new.warehouse,
                                 'why', 'COM uploads are switched off for this warehouse'));
    exception when others then null;
    end;
    return null;
  end if;
  return new;
end $$;

-- coolerco_com_case_repairs has no notification column: give the repairs table its own small gate
create or replace function public.coolerco_trg_com_wh_gate_repair()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(new.client_code, 'MAGNUM') = 'MAGNUM' and not public.coolerco_com_wh_on(new.warehouse, new.case_number) then
    begin
      insert into public.coolerco_engine_log (case_number, event, source, result)
      values (new.case_number, 'com_switch_off', tg_table_name,
              jsonb_build_object('skipped', 'CASE REPAIR', 'warehouse', new.warehouse, 'why', 'COM uploads are switched off for this warehouse'));
    exception when others then null;
    end;
    return null;
  end if;
  return new;
end $$;

drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_updates;
create trigger zz_coolerco_com_wh_gate before insert on public.coolerco_com_updates
  for each row execute function public.coolerco_trg_com_wh_gate();
drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_case_repairs;
create trigger zz_coolerco_com_wh_gate before insert on public.coolerco_com_case_repairs
  for each row execute function public.coolerco_trg_com_wh_gate_repair();

create or replace function public.coolerco_com_users()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $function$
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor']) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'warehouses', (select coalesce(jsonb_agg(jsonb_build_object('code', w.warehouse_code, 'name', w.com_name, 'office', w.com_portal_user,
                        'logistics', w.com_logistics_user, 'workshop', w.com_workshop_user, 'uploads_on', w.com_uploads_on) order by w.warehouse_code), '[]')
                     from public.coolerco_warehouse_settings w),
    'slots', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'warehouse', s.warehouse_code, 'type', s.worker_type, 'slot_no', s.slot_no,
                   'routeiq', s.routeiq_username, 'person', s.person_name, 'com_portal_user', s.com_portal_user, 'has_login', s.user_id is not null, 'active', s.active)
                   order by s.warehouse_code, s.worker_type, s.slot_no), '[]') from public.coolerco_field_slots s),
    'users', (select coalesce(jsonb_agg(jsonb_build_object('user_id', u.id, 'email', u.email, 'com_portal_user', m.com_portal_user,
                   'roles', (select string_agg(distinct a.role_code, ', ') from public.coolerco_user_access a where a.user_id = u.id and a.active),
                   'warehouses', (select string_agg(distinct a.warehouse_code, ', ') from public.coolerco_user_access a where a.user_id = u.id and a.active))
                   order by u.email), '[]')
                from auth.users u left join public.coolerco_user_com_portal m on m.user_id = u.id
               where exists (select 1 from public.coolerco_user_access a where a.user_id = u.id and a.active
                               and a.role_code in ('system_admin', 'administrator', 'manager', 'supervisor', 'supplier'))
                  or m.user_id is not null),
    'send_routing', (select coalesce(com_send_routing, true) from public.coolerco_clients where code = 'MAGNUM'),
    'auto_wpt', coalesce((select value #>> '{}' from public.coolerco_settings where key = 'com_auto_wpt'), 'true') = 'true',
    'has_wh_switch', true);
end $function$;

create or replace function public.coolerco_com_user_set(p_what text, p_id text, p_value text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $function$
declare v text := nullif(trim(coalesce(p_value, '')), '');
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor']) then raise exception 'Not allowed'; end if;
  if v is not null and length(v) > 100 then raise exception 'Username too long'; end if;
  case p_what
    when 'slot' then update public.coolerco_field_slots set com_portal_user = v, updated_at = now(), updated_by = auth.uid() where id = p_id::uuid;
    when 'user' then
      if v is null then delete from public.coolerco_user_com_portal where user_id = p_id::uuid;
      else insert into public.coolerco_user_com_portal (user_id, com_portal_user) values (p_id::uuid, v)
           on conflict (user_id) do update set com_portal_user = excluded.com_portal_user, updated_at = now(), updated_by = auth.uid(); end if;
    when 'wh_office' then update public.coolerco_warehouse_settings set com_portal_user = v, updated_at = now() where warehouse_code = p_id;
    when 'wh_logistics' then update public.coolerco_warehouse_settings set com_logistics_user = v, updated_at = now() where warehouse_code = p_id;
    when 'wh_workshop' then update public.coolerco_warehouse_settings set com_workshop_user = v, updated_at = now() where warehouse_code = p_id;
    when 'wh_uploads' then
      if not public.coolerco_has_role(array['system_admin', 'administrator']) then raise exception 'Only administrators change this'; end if;
      update public.coolerco_warehouse_settings set com_uploads_on = (v = 'true'), updated_at = now() where warehouse_code = p_id;
    when 'send_routing' then
      if not public.coolerco_has_role(array['system_admin', 'administrator']) then raise exception 'Only administrators change this'; end if;
      update public.coolerco_clients set com_send_routing = (v = 'true'), updated_at = now() where code = coalesce(p_id, 'MAGNUM');
    when 'auto_wpt' then
      if not public.coolerco_has_role(array['system_admin', 'administrator']) then raise exception 'Only administrators change this'; end if;
      update public.coolerco_settings set value = to_jsonb(coalesce(v, 'false')) where key = 'com_auto_wpt';
    else raise exception 'Unknown setting %', p_what;
  end case;
  return found;
end $function$;

select warehouse_code, com_name, com_uploads_on from public.coolerco_warehouse_settings order by warehouse_code;
