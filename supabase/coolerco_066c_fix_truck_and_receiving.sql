-- CoolerCo-Ops 066c — fixes found in the end-to-end test of 30 Nov 2026 (TEST only, run after 066 / 066b)
-- 1. A collected cooler is "on the truck": coolerco_assets.location_type may now be 'Vehicle'
--    (before: the 066 trigger failed on the Outlet/Warehouse check -> no truck stage, no "expected back").
-- 2. Receiving a cooler that the register has at a store (and no case brings back) asks first: reason 'at_store';
--    the Bay board offers "Receive anyway" (p_confirm = true).
-- 4. After a wrong cooler was scanned for an expected return, scanning the right cooler books the return (was: "Already in").
-- 3. A pick is released when its case closes (job card / Field app path did not release it; office close did) - otherwise the
--    cooler stays "Already picked for <old case>" after it comes back and can never be picked again. Old leftovers released too.
-- Add-only on coolerco_ objects. Rollback: coolerco_066c_rollback.sql

alter table public.coolerco_assets drop constraint if exists coolerco_assets_location_type_check;
alter table public.coolerco_assets add constraint coolerco_assets_location_type_check check (location_type in ('Outlet', 'Warehouse', 'Vehicle'));

drop function if exists public.coolerco_register_receive(text, text);
create or replace function public.coolerco_register_receive(p_code text, p_warehouse text default null, p_confirm boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.coolerco_assets; e public.coolerco_expected_returns; v_status text; v_by text; v_was text; v_wh text; v_repair text;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'sign_in'); end if;
  select * into a from public.coolerco_assets x
   where upper(trim(p_code)) in (upper(x.asset_number), upper(coalesce(x.serial_number, ''))) limit 1;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found', 'code', p_code); end if;
  if not public.coolerco_can_see(a.client_code, a.warehouse_code) then return jsonb_build_object('ok', false, 'reason', 'not_allowed'); end if;
  v_by := coalesce((select email from auth.users where id = auth.uid()), 'receiving');
  v_wh := coalesce(nullif(p_warehouse, ''), a.warehouse_code);
  v_was := a.status;

  select * into e from public.coolerco_expected_returns
   where client_code = a.client_code and asset = a.asset_number and status in ('open', 'wrong_asset') order by created_at limit 1;  -- 066c: also after a wrong scan
  -- a loaded cooler that did not go out (064) keeps its own receive
  if found and coalesce(e.reason, '') <> 'collected' then
    return public.coolerco_expected_return_receive(p_code, v_wh, e.id, 'receiving') || jsonb_build_object('ok', true, 'kind', 'not_done_return');
  end if;

  -- 066c: the register says this cooler is at a store and nothing expects it back -> ask first
  if a.location_type = 'Outlet' and e.id is null and not coalesce(p_confirm, false) then
    return jsonb_build_object('ok', false, 'reason', 'at_store', 'asset_number', a.asset_number, 'location_code', a.location_code,
      'store', coalesce((select o.name from public.coolerco_outlets o where o.client_code = a.client_code and o.outlet_code = a.location_code), a.location_code),
      'message', 'The register says this cooler is at a store and no case is bringing it back. Check it, then choose Receive anyway.');
  end if;
  if a.location_type = 'Warehouse' and e.id is null then
    return jsonb_build_object('ok', true, 'kind', 'already_in', 'asset_number', a.asset_number, 'status', a.status,
                              'bay', public.coolerco_register_bay(a.status, a.location_type), 'message', 'Already in the warehouse');
  end if;

  select k.case_number into v_repair from public.coolerco_cases k
   where k.client_code = a.client_code and k.case_type ilike 'Repair at Workshop%' and k.asset_repaired = a.asset_number
     and not public.coolerco_case_is_closed(k.status_reason) order by k.created_on desc limit 1;
  v_status := case when v_repair is not null then 'In warehouse, awaiting repair' else 'In warehouse, to audit' end;

  insert into public.coolerco_asset_movements (client_id, asset, bar_code, movement, warehouse, case_number, how, by_user, by_label, client_code,
         case_type, movement_code, asset_role, from_kind, from_code, to_kind, to_code, status_before, status_after, source)
  values (gen_random_uuid(), a.asset_number, a.asset_number, 'receive', v_wh, coalesce(e.case_number, v_repair), 'scanner', auth.uid(), v_by, a.client_code,
          e.case_type, 'CC-RECEIVE', 'removed', coalesce(a.location_type, 'Vehicle'), a.location_code, 'Warehouse', v_wh, v_was, v_status, 'register_receive');
  update public.coolerco_assets set location_type = 'Warehouse', location_code = v_wh, warehouse_code = coalesce(warehouse_code, v_wh), status = v_status,
         notes = nullif(trim(regexp_replace(coalesce(notes, ''), '\s*\[after receiving: [^]]*\]', '', 'g')), ''), updated_at = now(), updated_by = v_by
   where id = a.id;
  if e.id is not null then
    update public.coolerco_expected_returns set status = 'received', received_at = now(), received_by = v_by, received_scan = p_code, received_source = 'receiving'
     where id = e.id;
  end if;
  return jsonb_build_object('ok', true, 'kind', case when e.id is not null then 'expected' else 'unexpected' end,
    'asset_number', a.asset_number, 'status', v_status, 'bay', public.coolerco_register_bay(v_status, 'Warehouse'),
    'repair_case', v_repair, 'from_case', e.case_number,
    'message', case when v_repair is not null then 'Received - goes to the repair bay for ' || v_repair
                    when e.id is not null then 'Received - to audit'
                    else 'Received (not expected) - to audit' || case when a.location_type = 'Outlet' then ' (register had it at ' || coalesce(a.location_code, '?') || ')' else '' end end);
end $$;
revoke all on function public.coolerco_register_receive(text, text, boolean) from public, anon;
grant execute on function public.coolerco_register_receive(text, text, boolean) to authenticated;

-- 3. release the pick when the case closes ------------------------------------------------------------------------------------
create or replace function public.coolerco_trg_release_pick_on_close() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    if public.coolerco_case_is_closed(new.status_reason) and not public.coolerco_case_is_closed(coalesce(old.status_reason, 'Open')) then
      update public.coolerco_client_picks set released_at = now(), released_by = 'CoolerCo rules',
             release_reason = 'Case closed: ' || coalesce(new.status_reason, '?')
       where case_number = new.case_number and released_at is null;
    end if;
  exception when others then
    begin insert into public.coolerco_engine_log (case_number, event, source, result) values (new.case_number, 'release_pick', 'case_closed', jsonb_build_object('error', sqlerrm)); exception when others then null; end;
  end;
  return null;
end $$;
drop trigger if exists coolerco_release_pick_on_close on public.coolerco_cases;
create trigger coolerco_release_pick_on_close after update of status_reason on public.coolerco_cases
  for each row execute function public.coolerco_trg_release_pick_on_close();

update public.coolerco_client_picks p set released_at = now(), released_by = 'CoolerCo rules (066c)', release_reason = 'Case already closed'
 where p.released_at is null
   and exists (select 1 from public.coolerco_cases k where k.case_number = p.case_number and public.coolerco_case_is_closed(k.status_reason));

select 'ok 066c' as result, (select pg_get_constraintdef(oid) from pg_constraint where conname = 'coolerco_assets_location_type_check') as location_types;
