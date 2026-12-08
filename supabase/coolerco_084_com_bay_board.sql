-- =====================================================================
-- 084  Bay board for Magnum (COM) coolers (Wanda 8 Dec 2026)
-- "I still need to see the COM assets as well - and as we will be running it in our app, I need visibility."
-- COM stays the master of where a Magnum cooler is; this only READS. One read-only function:
--   coolerco_com_bay_board(p_warehouse) - every Magnum cooler of one RTMA warehouse (WH + WS) by bay, from its COM
--   status, with what CoolerCo knows that COM does not show yet ("pending in COM"):
--     * picked for a case (warehouse picking)        -> Loading
--     * scanned onto the truck (Field app load scan)  -> On the truck
--     * expected back / collected (TO REPAIR, removal
--       closure queued, expected return open)         -> On the truck (coming back)
--     * the last COM step still to send / not yet Done in COM, shown on the tile
--   p_warehouse = an app warehouse code (JHB, CPT, ...). 'UAT' = the COM UAT test coolers (TEST only, coolerco_uat_assets).
--   Same columns as coolerco_register_bay_board (so the board shows both) + bar_code, local_code, com_status, pending.
-- Signed-in users who may see Magnum, for warehouses on their access (all-scope users: all). Nothing is written.
-- Rollback: coolerco_084_rollback.sql. Plain ASCII. Safe to run twice.
-- =====================================================================

create or replace function public.coolerco_com_bay_for(p_status text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case lower(trim(coalesce(p_status, '')))
    when 'to audit' then 'receiving'
    when 'to be repaired' then 'repair' when 'to be refurbished' then 'repair' when 'broken' then 'repair'
    when 'ready to work' then 'rtw'
    when 'to be branded' then 'branding'
    when 'to be scrapped' then 'scrap' when 'waiting for action' then 'scrap'
    when 'in transit' then 'truck'
    else 'receiving' end
$$;

create or replace function public.coolerco_com_bay_board(p_warehouse text default 'JHB')
returns table(client_code text, asset_number text, serial_number text, model_code text, model text, condition text, branding text,
              status text, location_type text, location_code text, location_name text, warehouse_code text, bay text, has_label boolean,
              open_case text, open_case_type text, picked_for text, bar_code text, local_code text, com_status text, pending text)
language sql stable security definer set search_path = public, pg_temp as $$
  with ok as (
    select auth.uid() is not null and public.coolerco_can_see_magnum()
       and (public.coolerco_scope_all() or p_warehouse = 'UAT' or p_warehouse = any (public.coolerco_my_warehouses())) as yes
  ),
  wh as (select s.com_name from public.coolerco_warehouse_settings s where s.warehouse_code = p_warehouse),
  base as (
    select a.name, a.serial_number, a.product_base, a.condition, a.brand_hierarchy, a.asset_status, a.bar_code,
           coalesce(nullif(a.local_code, ''), a.sap_number) as local_code, a.assign_account as place
      from public.assets_live a, wh
     where p_warehouse <> 'UAT' and a.asset_location in ('Warehouse', 'Workshop') and a.assign_account like wh.com_name || ' W%'
    union all
    select u.name, u.serial_number, u.product_base, u.condition, u.brand_hierarchy, u.asset_status, u.bar_code, u.local_code, u.uat_account
      from public.coolerco_uat_assets u
     where p_warehouse = 'UAT' and u.uat_account not ilike '%at the store%'
  ),
  open_cases as (   -- open COM cases (incl. UAT copies) of this warehouse, one row per cooler role
    select c.local_case, c.com_case, c.case_type, x.ast
      from public.coolerco_com_cases c
      cross join lateral (values (c.asset_delivered), (c.asset_removed), (c.asset_repaired)) x(ast)
     where c.status_reason in ('Open', 'In Progress', 'In Service', 'Waiting', 'On Hold') and x.ast is not null
       and (p_warehouse = 'UAT' and c.local_case like 'UAT-%' or c.warehouse_workshop = (select com_name from wh))
  ),
  oc as (select distinct on (ast) ast, local_case, case_type from open_cases order by ast, local_case),
  picks as (
    select distinct on (p.selected_asset_name) p.selected_asset_name as ast, p.case_number
      from public.routing_warehouse_preparation p
      join open_cases o on p.case_number in (o.local_case, o.com_case)
     where p.selected_asset_name is not null
     order by p.selected_asset_name, p.asset_selected_at desc nulls last
  ),
  loads as (
    select distinct on (l.asset) l.asset as ast, l.case_number
      from public.coolerco_field_load_scans l
      join open_cases o on l.case_number in (o.local_case, o.com_case)
     where l.result = 'ok' and l.asset is not null
     order by l.asset, l.scanned_at desc
  ),
  pend as (   -- the latest COM step about this cooler that COM has not got / not confirmed yet
    select distinct on (z.ast) z.ast, z.notification, z.status, z.case_number, z.bucket
      from (select u.asset_ref as ast, u.asset_bucket as bucket, u.notification, u.status, u.case_number, u.created_at from public.coolerco_com_updates u
             where u.status in ('to_send', 'exported') and u.asset_ref is not null
            union all
            select u.asset_ref2, u.asset_bucket2, u.notification, u.status, u.case_number, u.created_at from public.coolerco_com_updates u
             where u.status in ('to_send', 'exported') and u.asset_ref2 is not null) z
     order by z.ast, z.created_at desc
  ),
  back as (   -- coming back: collected coolers whose closure is queued, or an open expected return (064)
    select p.ast, p.case_number from pend p where p.bucket = 'Asset Removed'
    union
    select e.asset, e.case_number from public.coolerco_expected_returns e
     where e.status in ('open', 'wrong_asset') and (e.client_code is null or e.client_code = 'MAGNUM')
  ),
  allrows as (
    select b.*, false as coming_back from base b
    union all
    select coalesce(a.name, u.name, k.ast), coalesce(a.serial_number, u.serial_number), coalesce(a.product_base, u.product_base),
           coalesce(a.condition, u.condition), coalesce(a.brand_hierarchy, u.brand_hierarchy), coalesce(a.asset_status, u.asset_status),
           coalesce(a.bar_code, u.bar_code), coalesce(nullif(a.local_code, ''), a.sap_number, u.local_code), coalesce(a.assign_account, u.uat_account), true
      from back k
      join open_cases o on k.case_number in (o.local_case, o.com_case) and o.ast = k.ast
      left join public.assets_live a on a.name = k.ast
      left join public.coolerco_uat_assets u on u.name = k.ast
     where not exists (select 1 from base b where b.name = k.ast)
  )
  select 'MAGNUM'::text, r.name, r.serial_number, r.product_base, regexp_replace(coalesce(r.product_base, ''), '^\s*[A-Za-z0-9-]+\s*-\s*', ''),
         r.condition, r.brand_hierarchy,
         case when r.coming_back then 'Coming back' when l.ast is not null then 'On the truck' when pk.ast is not null then 'Picked'
              else coalesce(r.asset_status, '-') end,
         case when r.coming_back or l.ast is not null then 'Vehicle' else 'Warehouse' end, null::text, r.place, p_warehouse,
         case when r.coming_back or l.ast is not null then 'truck' when pk.ast is not null then 'loading' else public.coolerco_com_bay_for(r.asset_status) end,
         (r.bar_code is not null and r.bar_code <> ''),
         oc.local_case, oc.case_type, coalesce(pk.case_number, l.case_number), r.bar_code, r.local_code, r.asset_status,
         case when pe.ast is not null then pe.notification || case when pe.status = 'to_send' then ' (to send)' else ' (sent, not Done)' end end
    from allrows r
    cross join ok
    left join oc on oc.ast = r.name
    left join picks pk on pk.ast = r.name
    left join loads l on l.ast = r.name
    left join pend pe on pe.ast = r.name
   where ok.yes
   order by r.name
$$;
grant execute on function public.coolerco_com_bay_board(text) to authenticated;

select 'coolerco_084 applied' as result;
