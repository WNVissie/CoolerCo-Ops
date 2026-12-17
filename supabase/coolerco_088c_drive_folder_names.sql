-- coolerco_088c · TEST first (17 Dec 2026)
-- drive-connect keeps the top job card folder's path and the concessionaire folder names it finds,
-- so they can be checked against the Responsible Ordering Party names before saving is switched on.
-- Rollback: alter table coolerco_drive_auth drop column if exists top_folder_path, drop column if exists folder_names, drop column if exists folders_read_at;
alter table coolerco_drive_auth add column if not exists top_folder_path text, add column if not exists folder_names jsonb, add column if not exists folders_read_at timestamptz;
