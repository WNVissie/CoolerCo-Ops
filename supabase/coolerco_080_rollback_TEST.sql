-- 080 ROLLBACK (TEST only): view without UAT barcodes again; the added columns stay (harmless) but are emptied.
create or replace view public.coolerco_pick_assets as
 select a.name, a.bar_code, a.local_code, a.product_base, a.product_variant, a.condition, a.brand_hierarchy, a.asset_status,
        a.assign_account, a.asset_location, a.points_of_sale, false as is_uat
   from assets_live a
 union all
 select u.name, null::text, null::text, u.product_base, u.product_variant, u.condition, u.brand_hierarchy, u.asset_status,
        'RTMA Gauteng WH'::text, 'Warehouse'::text, null::text, true
   from public.coolerco_uat_assets u;
do $r$ declare d text; begin
  for d in select def from public.coolerco_fn_backup where script = '080' loop execute d; end loop;
end $r$;
update public.coolerco_uat_assets set bar_code = null, local_code = null, serial_number = null;
select 'coolerco_080 rolled back' as result;
