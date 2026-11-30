-- Rollback of 066c: back to the 066 receive function and the Outlet/Warehouse check.
-- Coolers left on the truck are put back in their warehouse first (status kept).
update public.coolerco_assets set location_type = 'Warehouse', location_code = coalesce(warehouse_code, location_code) where location_type = 'Vehicle';
alter table public.coolerco_assets drop constraint if exists coolerco_assets_location_type_check;
alter table public.coolerco_assets add constraint coolerco_assets_location_type_check check (location_type in ('Outlet', 'Warehouse'));
drop trigger if exists coolerco_release_pick_on_close on public.coolerco_cases;
drop function if exists public.coolerco_trg_release_pick_on_close();
drop function if exists public.coolerco_register_receive(text, text, boolean);
create or replace function public.coolerco_register_receive(p_code text, p_warehouse text default null)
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
   where client_code = a.client_code and asset = a.asset_number and status = 'open' order by created_at limit 1;
  -- a loaded cooler that did not go out (064) keeps its own receive
  if found and coalesce(e.reason, '') <> 'collected' then
    return public.coolerco_expected_return_receive(p_code, v_wh, e.id, 'receiving') || jsonb_build_object('ok', true, 'kind', 'not_done_return');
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
                    else 'Received (not expected) - to audit' end);
end $$;
revoke all on function public.coolerco_register_receive(text, text) from public, anon;
grant execute on function public.coolerco_register_receive(text, text) to authenticated;

select 'ok 066c rolled back' as result;
