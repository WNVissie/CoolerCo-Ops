-- Rollback of 066: 049's single guard back on the 3 routing tables; new functions + trigger removed.
-- Coolers already "In transit to warehouse" stay so; receive them with the old screens or set them by hand.
do $$
declare t text;
begin
  foreach t in array array['routing_routes', 'routing_route_versions', 'routing_route_stops'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop policy if exists coolerco_magnum_guard_read on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_ins on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_upd on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard_del on public.%I', t);
    execute format('drop policy if exists coolerco_magnum_guard on public.%I', t);
    execute format('create policy coolerco_magnum_guard on public.%I as restrictive for all to authenticated using ((select not public.coolerco_magnum_blocked()))', t);
  end loop;
end $$;
drop function if exists public.coolerco_route_open_to_me(uuid);
drop trigger if exists coolerco_register_move_zcollected on public.coolerco_asset_movements;
drop function if exists public.coolerco_trg_register_collected();
drop function if exists public.coolerco_register_receive(text, text);
drop function if exists public.coolerco_register_check(text);
drop function if exists public.coolerco_register_bay_board(text, text);
drop function if exists public.coolerco_register_bay(text, text);
-- movement type CC-RECEIVE stays (movements may point at it)
