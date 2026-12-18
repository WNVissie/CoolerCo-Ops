-- Rollback 089 · removes the issues column (the issue text also stays in notes)
drop index if exists public.coolerco_asset_touch_issues_idx;
alter table public.coolerco_asset_touch drop column if exists issues;
