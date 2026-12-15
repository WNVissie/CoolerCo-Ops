-- =====================================================================
-- 087  COM uploads level per warehouse: Off / Routing and picking / All steps
-- Wanda 15 Dec 2026: after the George pilot, other warehouses can start with routing and picking
-- only. RouteIQ routes, CoolerCo picks, and only these steps go to COM:
--   WITHIN PROPOSED TIME, the ROUTE TO INFORMATION case update, ASSET PICKED and OUT OF STOCK
--   (OUT OF STOCK goes too: the warehouse closes those, not drivers - Wanda 15 Dec).
-- Drivers still close their cases in COM. Closures (SERVICE COMPLETE, TO REPAIR, not-done reasons)
-- and Case Repair lines are held for a warehouse at the routing level (logged as com_switch_off).
-- Changes:
--   1. coolerco_warehouse_settings.com_uploads_level text: 'off' | 'routing' | 'all'.
--      First run: com_uploads_on = true -> 'all', else 'off'. com_uploads_on is kept in step
--      (true only at 'all') so the older screens and functions keep working.
--   2. coolerco_com_wh_level(warehouse, case): the level ('all' when the warehouse cannot be found,
--      as 077 let those lines through). coolerco_com_wh_on() now means level = 'all' (unchanged
--      for every warehouse that is off or all).
--   3. The two 077 gate triggers use the level.
--   4. coolerco_com_user_set('wh_uploads', code, 'off'|'routing'|'all') - 'true'/'false' still work
--      (older screen). coolerco_com_users() returns uploads_level and has_wh_level.
--   5. coolerco_com_wh_levels(): { com_name/code: level } for signed-in users (Field app).
-- Old functions saved in coolerco_fn_backup (script 087). Plain ASCII. Safe to run twice.
-- TEST first. Not part of the 15 Dec production run.
-- =====================================================================

insert into public.coolerco_fn_backup (script, fn, def, saved_at)
select '087', x.fn, x.def, now()
from (
  select 'coolerco_com_users' as fn, pg_get_functiondef('public.coolerco_com_users()'::regprocedure) as def
  union all select 'coolerco_com_user_set', pg_get_functiondef('public.coolerco_com_user_set(text, text, text)'::regprocedure)
  union all select 'coolerco_com_wh_on', pg_get_functiondef('public.coolerco_com_wh_on(text, text)'::regprocedure)
  union all select 'coolerco_trg_com_wh_gate', pg_get_functiondef('public.coolerco_trg_com_wh_gate()'::regprocedure)
  union all select 'coolerco_trg_com_wh_gate_repair', pg_get_functiondef('public.coolerco_trg_com_wh_gate_repair()'::regprocedure)
) x
where not exists (select 1 from public.coolerco_fn_backup b where b.script = '087' and b.fn = x.fn);

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'coolerco_warehouse_settings' and column_name = 'com_uploads_level') then
    alter table public.coolerco_warehouse_settings add column com_uploads_level text not null default 'off'
      check (com_uploads_level in ('off', 'routing', 'all'));
    update public.coolerco_warehouse_settings set com_uploads_level = case when com_uploads_on then 'all' else 'off' end;
  end if;
end $$;

-- which steps a warehouse at the routing level sends
create or replace function public.coolerco_com_routing_step(p_notification text)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_notification in ('WITHIN PROPOSED TIME', 'ROUTE TO INFORMATION', 'OUT OF STOCK')
                  or p_notification ~ '^ASSET PICKED', false)
$$;

create or replace function public.coolerco_com_wh_level(p_wh text, p_case text default null)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  with w as (
    select coalesce(nullif(p_wh, ''),
                    (select c.warehouse_workshop from public.coolerco_com_cases c where c.com_case = p_case and c.warehouse_workshop is not null limit 1)) as wh
  )
  select coalesce((select s.com_uploads_level from public.coolerco_warehouse_settings s, w
                    where w.wh in (s.com_name, s.warehouse_code) limit 1), 'all')
$$;
revoke all on function public.coolerco_com_wh_level(text, text) from public, anon;
grant execute on function public.coolerco_com_wh_level(text, text) to authenticated;

create or replace function public.coolerco_com_wh_on(p_wh text, p_case text default null)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.coolerco_com_wh_level(p_wh, p_case) = 'all'
$$;
revoke all on function public.coolerco_com_wh_on(text, text) from public, anon;
grant execute on function public.coolerco_com_wh_on(text, text) to authenticated;

create or replace function public.coolerco_trg_com_wh_gate()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_level text;
begin
  if coalesce(new.client_code, 'MAGNUM') <> 'MAGNUM' then return new; end if;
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

create or replace function public.coolerco_trg_com_wh_gate_repair()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_level text;
begin
  if coalesce(new.client_code, 'MAGNUM') <> 'MAGNUM' then return new; end if;
  v_level := public.coolerco_com_wh_level(new.warehouse, new.case_number);
  if v_level = 'all' then return new; end if;
  begin
    insert into public.coolerco_engine_log (case_number, event, source, result)
    values (new.case_number, 'com_switch_off', tg_table_name,
            jsonb_build_object('skipped', 'CASE REPAIR', 'warehouse', new.warehouse, 'level', v_level,
                               'why', case v_level when 'routing' then 'This warehouse sends routing and picking only; repairs are captured in COM'
                                                   else 'COM uploads are switched off for this warehouse' end));
  exception when others then null;
  end;
  return null;
end $$;
-- the 077 triggers already point at these two functions; recreate them in case 077's triggers were dropped
drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_updates;
create trigger zz_coolerco_com_wh_gate before insert on public.coolerco_com_updates
  for each row execute function public.coolerco_trg_com_wh_gate();
drop trigger if exists zz_coolerco_com_wh_gate on public.coolerco_com_case_repairs;
create trigger zz_coolerco_com_wh_gate before insert on public.coolerco_com_case_repairs
  for each row execute function public.coolerco_trg_com_wh_gate_repair();

-- Field app: level per warehouse (com_name and code), read only
create or replace function public.coolerco_com_wh_levels()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_object_agg(k, lvl), '{}'::jsonb)
  from (select s.com_name as k, s.com_uploads_level as lvl from public.coolerco_warehouse_settings s where s.com_name is not null
        union all select s.warehouse_code, s.com_uploads_level from public.coolerco_warehouse_settings s) x
$$;
revoke all on function public.coolerco_com_wh_levels() from public, anon;
grant execute on function public.coolerco_com_wh_levels() to authenticated;

create or replace function public.coolerco_com_users()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $function$
begin
  if not public.coolerco_has_role(array['system_admin', 'administrator', 'manager', 'supervisor']) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'warehouses', (select coalesce(jsonb_agg(jsonb_build_object('code', w.warehouse_code, 'name', w.com_name, 'office', w.com_portal_user,
                        'logistics', w.com_logistics_user, 'workshop', w.com_workshop_user, 'uploads_on', w.com_uploads_on,
                        'uploads_level', w.com_uploads_level) order by w.warehouse_code), '[]')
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
    'has_wh_switch', true,
    'has_wh_level', true);
end $function$;

create or replace function public.coolerco_com_user_set(p_what text, p_id text, p_value text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $function$
declare v text := nullif(trim(coalesce(p_value, '')), ''); v_level text;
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
      v_level := case lower(coalesce(v, 'off')) when 'true' then 'all' when 'false' then 'off' else lower(v) end;
      if v_level not in ('off', 'routing', 'all') then raise exception 'Level must be off, routing or all'; end if;
      update public.coolerco_warehouse_settings set com_uploads_level = v_level, com_uploads_on = (v_level = 'all'), updated_at = now()
       where warehouse_code = p_id;
      begin
        insert into public.coolerco_engine_log (case_number, event, source, result)
        values (null, 'com_level_set', 'coolerco_com_user_set', jsonb_build_object('warehouse', p_id, 'level', v_level, 'by', auth.uid()));
      exception when others then null;
      end;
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

select warehouse_code, com_name, com_uploads_level, com_uploads_on from public.coolerco_warehouse_settings order by warehouse_code;
