# Job card saver on production (George go-live, 17 Dec 2026 after 17:00)
Needs the main production alignment first (coolerco_field_job_cards and coolerco_all_cases must exist).
1. Run 088, then 088c, 088d, 088e on production (rollbacks: 088_rollback.sql, comments in 088c/088d/088e).
2. Deploy edge functions job-card-save and drive-connect to production (verify_jwt false). Secrets ONEDRIVE_CLIENT_ID / ONEDRIVE_CLIENT_SECRET are already on production.
3. Wanda adds the production redirect URI to the Azure app "CoolerCo Job cards" (Authentication > Web): https://<production ref>.supabase.co/functions/v1/drive-connect
4. Set coolerco_job_card_destination.top_folder to her Job Cards Magnum share link; make a 64-hex connect state; Wanda opens the production connect link.
5. Check the folder list read (17 folders), then enabled = true and run 088b_prod. Saving stays off until Wanda says go.
