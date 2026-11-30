-- CoolerCo-Ops 067 - a cancelled case whose cooler is already on the driver's truck (Wanda 30 Nov 2026)
-- Rule: if the cooler was scanned out (picked for the case and the driver has left with it), a cancel does NOT put it
-- straight back to Ready to work. It goes on Expected back and is only received when the same cooler is scanned back
-- into the warehouse - the same as a not-done visit. A cancel before the truck leaves still puts it straight back.
-- "On the truck" = a pick / load / reserve of this case that is not reversed AND, on a route of this case, the driver
-- tapped Start trip (left_warehouse) or a stop event exists, or a 'load' movement exists.
-- Add-only on coolerco_ objects; the old function is kept in coolerco_fn_backup ('067'). Rollback: coolerco_067_rollback.sql

create table if not exists public.coolerco_fn_backup (script text, fn text, def text not null, saved_at timestamptz not null default now(), primary key (script, fn));
alter table public.coolerco_fn_backup enable row level security;
revoke all on public.coolerco_fn_backup from anon, authenticated;
insert into public.coolerco_fn_backup (script, fn, def)
select '067', 'coolerco_reverse_case_movements', pg_get_functiondef('public.coolerco_reverse_case_movements(text, boolean, text, uuid)'::regprocedure)
on conflict (script, fn) do nothing;

create or replace function public.coolerco_cooler_on_truck(p_case text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.coolerco_asset_movements m
                  where m.case_number = p_case and not m.reversed and m.movement in ('pick', 'load', 'reserve'))
     and (
       exists (select 1 from public.coolerco_asset_movements m where m.case_number = p_case and not m.reversed and m.movement = 'load')
       or exists (select 1 from public.routing_route_stops s
                   where s.case_number = p_case
                     and (exists (select 1 from public.coolerco_field_route_events e where e.route_id = s.route_id and e.event_type = 'left_warehouse')
                          or exists (select 1 from public.coolerco_field_stop_events f where f.route_id = s.route_id)))
     )
$$;
revoke all on function public.coolerco_cooler_on_truck(text) from public, anon, authenticated;

create or replace function public.coolerco_reverse_case_movements(p_case text, p_only_loaded boolean, p_source text, p_source_id uuid)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; v_n int := 0;
begin
  if p_only_loaded then
    return public.coolerco_expect_return(p_case, p_source);   -- 064: booked back only by the receiving scan
  end if;
  -- 067: cancelled while the cooler is on the driver's truck -> it must be scanned back into the warehouse
  if public.coolerco_cooler_on_truck(p_case) then
    v_n := public.coolerco_expect_return(p_case, 'cancelled on route');
    insert into public.coolerco_case_events (case_number, event_type, reason_code, notes, actor_type)
    select p_case, 'note', 'EXPECTED_BACK', 'Cancelled while the cooler was on the truck - scan it back into the warehouse', 'system'
     where exists (select 1 from public.coolerco_cases where case_number = p_case);
    return v_n;
  end if;
  for m in select * from public.coolerco_asset_movements
            where case_number = p_case and not reversed and movement not in ('reverse', 'unreserve', 'unpick', 'audit', 'return') order by at desc
  loop
    insert into public.coolerco_asset_movements (asset, bar_code, movement, movement_code, warehouse, case_number, case_type, client_code, asset_role,
           from_kind, from_code, to_kind, to_code, status_before, status_after, how, expected, source, source_id, reverses, by_label, at)
    values (m.asset, m.bar_code, 'reverse', 'CC-REVERSE', m.warehouse, p_case, m.case_type, m.client_code, m.asset_role,
            m.to_kind, m.to_code, m.from_kind, m.from_code, m.status_after, m.status_before, 'system', m.expected, p_source, null, m.id, 'CoolerCo rules', clock_timestamp());
    update public.coolerco_asset_movements set reversed = true where id = m.id;
    v_n := v_n + 1;
  end loop;
  update public.coolerco_expected_returns set status = 'cancelled', note = coalesce(note || ' · ', '') || 'case cancelled' where case_number = p_case and status = 'open';
  return v_n;
end $$;
revoke all on function public.coolerco_reverse_case_movements(text, boolean, text, uuid) from public, anon, authenticated;

-- the cancel itself (058): keep the pick when the cooler is on the truck (the scan back releases it); say so in the answer
insert into public.coolerco_fn_backup (script, fn, def)
select '067', 'coolerco_case_cancel', pg_get_functiondef('public.coolerco_case_cancel(text, text, text)'::regprocedure)
on conflict (script, fn) do nothing;
do $$
declare d text; v_old text := 'if exists (select 1 from public.coolerco_client_picks where case_number = p_case and released_at is null) then';
        v_new text := 'v_truck := public.coolerco_cooler_on_truck(p_case);' || chr(10) ||
                      '  if not v_truck and exists (select 1 from public.coolerco_client_picks where case_number = p_case and released_at is null) then';
begin
  d := pg_get_functiondef('public.coolerco_case_cancel(text, text, text)'::regprocedure);
  if position('v_truck' in d) > 0 then raise notice '067: cancel already patched'; return; end if;
  if position(v_old in d) = 0 then raise exception '067: cancel function is not the 058 version - not patched'; end if;
  d := replace(d, v_old, v_new);
  d := replace(d, 'rt record; v_role text;', 'rt record; v_role text; v_truck boolean := false;');
  d := replace(d, 'return jsonb_build_object(''ok'', true, ''on_route'', rt.route_number, ''by'', v_role);',
                  'return jsonb_build_object(''ok'', true, ''on_route'', rt.route_number, ''by'', v_role, ''expected_back'', v_truck);');
  execute d;
end $$;

select 'ok 067' as result, (select prosrc like '%v_truck%' from pg_proc where proname = 'coolerco_case_cancel') as cancel_patched;
