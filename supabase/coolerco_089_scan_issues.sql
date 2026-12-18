-- 089 · Scan issues as data (TEST first; production only on Wanda's word, with 089_rollback)
-- The scanner ticks issues after a scan (No barcode, Requires branding, Rusted inside, No baskets,
-- No doors, Cosmetics required). Kept for reference and counting only: the cooler's status does not change.
-- The app keeps working without this script (it retries the save without the issues).
alter table public.coolerco_asset_touch add column if not exists issues text[];
create index if not exists coolerco_asset_touch_issues_idx on public.coolerco_asset_touch using gin (issues) where issues is not null;
comment on column public.coolerco_asset_touch.issues is 'Issues ticked at the scan (reference only, status unchanged)';
