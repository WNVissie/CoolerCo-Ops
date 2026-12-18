# CoolerCo-Ops — Project Overview & Hand-over

**Last updated:** 2026-12-15 · **Repo:** https://github.com/WNVissie/CoolerCo-Ops (branch `main`)
**Stack:** React 18 + Vite 5 · React Router v6 · Supabase JS v2 · Netlify · SheetJS (lazy, export only)
**Owner:** Wanda (SMART Project Partners). Explain in plain language, simple modern UI, icons, collapsible sections, small fonts, responsive, parallel + lazy loading, say whether server or browser is better.

Related docs (in the claude.ai project): `coolerco-field-mapping.md`, `coolerco-delivery-design.md`.

---

## 1. Golden rules

- **Two databases (since 2026-11-10):**
  - **TEST = `🟢[TEST] RTMA_Ops` `laljfgwngculogdzmqiu`** (paid project in the PROD organisation; cloned from production with Supabase "Restore to a New Project" on 2026-11-10 — one day behind at that moment; photos/files not copied; month-end billing cron switched **off**). **The UAT Netlify site points here.** All new work is applied and tested here first.
  - **PRODUCTION = RTMA_Ops `abgxjfeofgvimmimxvpa`**, shared with the RTMA dashboard (`rtma-cases-dashboard-netlify` / SMARTDash_RTMA), routing app and SmartSpares. **None of the scripts from 016 on are applied in production yet**, except 020a, 020c and 030a (read-only exports for the TEST copy job). 043 (close open tables) is waiting to be run after hours. Production only gets a script when Wanda says so, with its rollback.
- **Append/add only** — never alter, rename or drop existing objects of other apps. Show the script and get approval before applying.
- **Applying scripts:** the Supabase connector asks Wanda to confirm DDL and times out after 2 minutes. What works: Claude writes the script → **Wanda runs it in the SQL editor of the TEST project** ("Run and enable RLS", confirm the destructive-operations prompt) → Claude verifies with read-only checks and a `do $$ … raise exception … $$` test block (rolls itself back, leaves no test data).
- **Code workflow:** Claude has push access. Each change goes on a `claude/<topic>` branch; Wanda says **"merge"** → fast-forward to `main` → Netlify deploys. The app must keep working against a database that does not have the newer scripts (it falls back to the older screens) — keep that rule.
- Everything CoolerCo adds is prefixed **`coolerco_`** (planned WMS tables: `coolerco_wms_*`).
- **COM (Magnum's D365, built by Noesis) data is one-way**: `cases` and `assets_live` are imported by the dashboard; CoolerCo never writes to them.
- **Never write the full Supabase project URL (`https://<ref>.supabase.co`) in repo files** — it is the Netlify env var VITE_SUPABASE_URL and secret scanning fails the build. The bare project ref is fine.
- Do **not** change the dashboard repo. Its `CLAUDE.md` + `netlify/functions/upload-cases.js` are the reference for mapping rules.
- The app requires **sign-in** (SmartHub Supabase accounts). `assets_live` RLS only serves authenticated users.
- Two kinds of stock: **asset stock** (coolers in RTMA warehouses — this app) and **spares stock** (baskets, decals… — SmartSpares app, link only: https://smartsparesrtma.netlify.app/).

---

## 2. Data mapping (screen label → field)

| Label | Field |
|---|---|
| Status | `cases.status_reason` (`cases.status` is empty) |
| Open cases | status_reason in Open, In Progress, Waiting, In Service, **On Hold** |
| SLA | `sla_status` — **SLA Exceeded = closed early (good)**; values: SLA Met, SLA Exceeded, SLA Not Met, Open Case SLA Not Met, Open Case SLA Not Measured, SLA Not Measured, Cancelled by Organisation, Cancelled - Out of Stock, Exception - Rejected/Error |
| Concessionaire | `responsible_ordering_party` (never "customer") |
| POS | `point_of_sale`, `pos_local_code` |
| Warehouse (cases) | `warehouse_workshop` = "RTMA Gauteng" |
| Warehouse (assets) | `assign_account` = "RTMA Gauteng WH" / "RTMA Gauteng WS" |
| Asset on a case | Delivery/Prepare → `asset_delivered`; Replacement → `asset_delivered` + `asset_removed`; Removal/Receive → `asset_removed`; Repair at Workshop / Shopper POS / Decal @WH → `asset_repaired`; Scrap / other → any; **`mapped_asset` only as fallback** |
| Requested | `requested_product_base`, `requested_asset_condition`, `requested_brand_hierarchy` |
| Condition | full COM label: `A - New`, `B - Good as New`, `C - Used`, `D - Back of House only` |
| Cases store | the **asset number** (`AST-…`), not barcode → barcode/local code search looks up `assets_live` first |
| Routes | `routing_routes`: route_number, warehouse_group ("RTMA Gauteng"), resource_display_name, vehicle_code, planned_stop_count; stops: case_number, case_type, point_of_sale, outcome_status |
| Warehouse codes | JHB Gauteng, CPT Cape Town, BFN Bloemfontein, DBN Durban, EL East London, GEO George, NEL Nelspruit, POL Polokwane, PE Port Elizabeth (`warehouses` table holds uuid `id` + `code`) |

**CoolerCo stock** = `asset_location` in (Warehouse, Workshop) AND `assign_account` like `RTMA … WH/WS`. DDS (previous supplier), other suppliers and POS assets are **not** stock — only visible when an asset is searched (shows "where is it").

**Bays** (from COM status): To Audit → 🔴 RED Receiving · Waiting for Action (after a scrap case) → ⚫ SCRAP · To be Repaired / Refurbished / Broken → 🟠 ORANGE Repair · Ready to Work → 🟢 GREEN · To be Branded → 🟡 YELLOW (not available) · In Transit → 🔵 PENDING · To be Scrapped → ⚫ SCRAP · Missing → ⚠️.

---

## 3. Database objects added (all additive) — scripts in `supabase/`

**001** `coolerco_001_stock_and_case_search.sql`
- `coolerco_bay_for_status(text)` — status → bay
- `coolerco_wh_asset_stock` (view) — stock totals by warehouse / WH-WS / status / bay / type / condition
- `coolerco_case_search(...)` — open by default; search case no / POS / asset (barcode, local code, number across all 4 asset fields) / warehouse / case type / SLA / status open|closed|all / date field (created_on, begin_date, end_date, service_closure_date) + from/to; returns `total_count` + `case_row` (no raw_case); closed/all needs a filter
- 10 indexes `idx_cases_*`

**002** `coolerco_002_locations_families.sql`
- `coolerco_wh_locations` (warehouse → building → area) + `coolerco_wh_location_rules` (what belongs where; lowest priority wins)
  - Gauteng: Receiving WH · Main WH (BAU: RTW not A-New, picking/loading) · NCD WH (A-New incl. to be branded, scrap, refurb; NCD picking)
  - Cape Town & Durban: one building, NCD + BAU areas · others: one MAIN area
- `coolerco_asset_touch.location_id` (new column) — scans record building/area; `warehouse_id` is a **uuid** from `warehouses`
- `coolerco_asset_location_check` (view) + `coolerco_asset_location_summary` — results: WORKSHOP_NO_CASE, WRONG_PLACE, WRONG_WAREHOUSE, NO_AREA_ON_SCAN, NO_RULE, NOT_SCANNED, OK
- `coolerco_product_families` + `coolerco_product_base_family` — interim families (81 families for 96 bases, seeded from base description without code; codes can be letters e.g. `ZAF0001 - BICYCLE`)
- New tables: RLS on, authenticated read/write (tighten to admin role later)

**003** `coolerco_003_cases_portal.sql` (applied in 3 parts 003a tables / 003b functions / 003c lock-down + bucket)
- `coolerco_settings` (portal_catalogue_mode all|available, portal_daily_request_limit) · `coolerco_warehouse_settings` (app code → case code GT, CTN, DBN, BLM, GRG, EL, PE, POL, NEL; default SLA days)
- `coolerco_pos_warehouse` — 19,181 POS from `latest_pos_records` (warehouse) with latest-case fallback; 963 `needs_review`
- Catalogue = product families (+ display_name, description, asset_type, photo_path, show_in_portal, sort_order); 38 families switched on for the demo
- `coolerco_cases` (COM column names + originator/origin, requested_family_id, photo_paths, approval fields) · `coolerco_case_events` (audit) · `coolerco_reason_codes` · `coolerco_case_counters`
- Case number `CAS-ddmmyy-<case code>000001` (`coolerco_next_case_number`, restarts daily per warehouse, server-side lock)
- `coolerco_case_set_status(case, status, reason, notes)` — approve (→ Open, sets begin/end by SLA) / reject (→ Rejected)
- `coolerco_portal_links` (one token per POS, contact pre-filled from latest COM case, `otp_required` for later WhatsApp code) + `coolerco_portal_link_history` (trigger logs contact changes)
- **006** portal duplicate check: `coolerco_portal_context` returns `open_cases` (COM + CoolerCo) → portal shows "Already logged: case no." with *That's my problem* / *It's a different problem*
- Public portal may ONLY call `coolerco_portal_context(token)` and `coolerco_portal_submit(token, request)` (security definer); bucket `coolerco-cases` (private): anon upload only to `portal/<valid token>/`, staff full; catalogue photos in `catalogue/`
- **POS key = L-code** (`L18042450`) = `cases.pos_local_code` = `latest_pos_records.pos_id` = `assets_live.assign_account_local_code` (NOT `assets_live.pos_local_code`, which has no L)
- Rule: DROP/REVOKE only ever on new coolerco_ objects; never on existing tables

**004** Waiting for Action → SCRAP bay (follows Scrap an Asset cases) · **005** read-only windows: `coolerco_picking_queue(from, warehouse)` (routing preparation + route + stop) and `coolerco_asset_repairs(asset)` (COM repair lines) — security definer, signed-in only; the routing/repair tables' own permissions are unchanged

Demo link (OK GROCER CAROLINA 1245, L15060203, Gauteng, 3 assets): `/p/1WdAoeC9TEdWQBp77FVhHVp9`

Live numbers 2026-10-25: stock 8,926 (4,850 RTW) · open cases 4,499 · 37 workshop assets without an open repair case.

---

## 4. App pages (`src/pages`)

| Route | Page |
|---|---|
| `/` | Dashboard — stock, RTW, open, overdue, scans, picking (parallel) |
| `/cases` | Open cases by default; search panel (case/POS/asset, filters, 4 date fields); on-screen max 2 months unless a specific case/POS/asset; Excel export with record-count warning (longer periods allowed); drawer with asset roles + requested vs actual |
| `/assets` | Default = CoolerCo stock; search = any asset + "Where is it?"; lazy case history + bay scans |
| `/stock` | Asset Stock by warehouse and bay (WH + WS toggle) |
| `/stock/check` | Location Check — flags + list |
| `/scan` | Bay scan: barcode → building/area (★ expected) → bay → type → saves to `coolerco_asset_touch` |
| `/setup` | Admin: buildings/areas/rules · portal catalogue (tick, name, description, photo; all vs available mode) · product families |
| `/picking` | Warehouse Preparation board (read-only, `coolerco_picking_queue`): per date → route, Picked → RTW → Packed, asset + bay |
| `/routes` | Routing app routes (read) |
| `/portal` | POS Lookup (store → cases + assets) |
| `/requests` | CoolerCo cases / portal requests: Waiting for Approval → ✅ Approve / 🚫 Reject (reason); photos, history |
| `/portal-access` | Create a store's portal link, edit contact (logged), Copy / Open / WhatsApp / QR |
| `/p/<token>` | **Public customer portal** (no login, own small bundle): Repair / Collection (store's Magnum assets from COM) or New asset (catalogue families) → details + up to 3 compressed photos → reference number + timeline; "My requests" tab |
| `/newcase` | **Paused** (must not write to COM `cases`) |
| `/wms/*` | Receiving/Transfers/Stocktake/Dispatch → `coolerco_wms_*` tables **not created yet** |
| `/field` | **CoolerCo Field PWA** (installable, offline): Scan · My trip · Cases — see section 6 |
| `/scan/export`, `/scan/stocktake` | COM Touch sync (CSV) · Stock take exceptions |
| `/concessionaires`, `/c/<link>` | Concessionaire users / portal |

Helpers in `src/lib/helpers.js` (single source: statuses, SLA, case types, `caseAssets()`, conditions, warehouses translator, bays). Case search + Excel export in `src/lib/caseSearch.js`.

---

## 5. Agreed next steps (see `coolerco-delivery-design.md`)

1. ✅ Locations, stray flags, product families
2. **CoolerCo cases** (portal part ✅ built 2026-10-25; still to do: staff Delivery wizard, statuses after Open, SLA rules per area) — `coolerco_cases` (COM column names + originator CoolerCo/Customer/Concessionaire/Magnum + user/time), `coolerco_case_events` (audit), `coolerco_reason_codes`, `coolerco_sla_rules` (per case type + warehouse; Magnum 2 days, 3 for far areas). Delivery wizard: SLA end date auto (overridable), POS confirm + mandatory GPS with search, available models grouped by Product Variant + Condition + Brand Hierarchy (RTW minus reservations; To be Branded not available). Concessionaire/Magnum → Open; Customer → Waiting for Approval (approved by Magnum or concessionaire). Flow: Open → In Progress → ✅ Confirm → In Service → Planned (Routed) → Asset Picked → Loaded → Arrived → Completed → Left POS; not completed → Action Required → Cancelled (reason) or Resolved.
3. **Driver / job card** in the routing app: extra optional columns on `routing_job_cards` (contact no, received-by-other + details, original/delivered asset, swap); 3 photos; reasons Service Denied/Refused Entry, Location not Found, Asset Missing, Incorrect Asset Details; swap only within the **same product family** with warning; complete → asset to POS, out of stock, Assigned/Deployed via `coolerco_asset_movements` (never overwrite `assets_live`); new storage bucket for cases.
4. Mobile-style tripsheet redesign in the routing app.

> **History:** the dated build diary (25 Oct – 6 Dec 2026, old sections 6–24) is in **`CLAUDE-history.md`** in this folder. Section numbers there are unchanged. When something isn't answered here, search that file for the script number, page or feature before asking Wanda.

---

## 6. ▶ Current state (8 Dec 2026)

- **Main / UAT:** everything merged up to 7 Dec 14:40 incl. `claude/picking-tidy` (picking routes ⊕ expand / ⊖ collapse, remembered per device; picked cooler shows Barcode + Local code side by side, also in Choose a cooler; 🚚 Load truck: tap a cooler → 📷 Scan this cooler or type it, camera shows the coolers still to load (tap one to target it) + a type box).
- **Merged 7 Dec 15:35:** `claude/trip-barcodes` — trip sheet + job card show each cooler's **barcode + SAP no** (from `assets_live` by AST no), not the AST number; 📷 Check accepts barcode, SAP no or AST; stop header shows address + contact; status tag + line from the last COM step (079); job card finds COM UAT coolers (`coolerco_uat_assets`) and turns green (correct cooler) or red + buzz (not the planned cooler) after a scan or typing; trip card 📷 Check + ⌨ Type (barcode, local code or SAP no) for coolers without a barcode label; Gauteng WH pin fixed in the app. UAT coolers have no barcode loaded yet: 079 (TEST only) will add barcode / local code / serial to `coolerco_uat_assets` once Wanda sends a COM UAT export with those columns.
- **TEST:** every script up to **077** is applied. **078 APPLIED on TEST 7 Dec (first run by mistake on production: failed at line 1, nothing changed there):** Router To case-update line goes alone for Removal / Repair (only Deliver / Replacement wait for the picking). **079 APPLIED on TEST 7 Dec:** `coolerco_case_progress(cases[])` (last COM upload step per case → status it gives in COM, shown on My trip) + Gauteng warehouse pin moved to -26.1019, 28.2633 (old pin was 7.7 km from where the team starts; RouteIQ has the same old pin — freeze). **080 (TEST only) APPLIED 7 Dec + merged:** barcode / local code / serial for the COM UAT coolers from her 7 Dec "Active Assets" export (2,226 coolers), `coolerco_pick_assets` returns them, `coolerco_pick_lines` falls back to them, `coolerco_pick_scan` finds UAT coolers by barcode / local code. Branch `claude/uat-barcodes`: trip + job card show **Barcode + Local code (+ SAP no)**, no serial. **Local code = SAP no** (Wanda 7 Dec): local code is the maintained one; field + picking screens label it "SAP no" (value = local_code, else sap_number); matching accepts both. Job card (7 Dec 15:55, branch `claude/sap-label`): a scan / typed code only CHECKS against the planned cooler; the planned cooler stays on the job card (✅ / ⛔ + details of the scanned one) until the driver taps 🔁 Use this cooler instead (↩ to undo). **081 APPLIED on TEST 8 Dec + merged:** job card fault + repair dropdowns (`coolerco_job_codes` per client; Magnum repairs = the 103 COM repair names, `com_repair_name` = name sent to COM, blank = not sent; faults kept, never sent) + spares dropdown from SmartSpares `spare_items`; one Case Repair line per chosen mapped repair. Repairs work on **names only** (COM has no repair codes); Wanda sends her final list (repair name + COM repair name). **8 Dec (TEST data, no script):** Repair at Shopper POS / Repair at Workshop / Removal of Asset `routed` rules switched off (no ROUTE TO case update; COM fills Asset Repaired / Removed after WPT); open ROUTE TO lines for them skipped. ROUTE TO stays only for Deliver, Replacement, Decal @WH. Repair order in COM: WPT → Case Repair (✓ Done in 🛠 Repairs sent) → SERVICE COMPLETE. **082 + 083 APPLIED on TEST 8 Dec + merged:** Workshop tab lists queued + UAT cases first; 🛠 Workshop repairs tile in the Field app (job card without a stop, closure reasons from the case rules, no customer / signature; `coolerco_field_workshop_cases()` / `_outcomes(case)`); office close has fault / repairs / spares lists for repair cases and workshop reasons (Technician mobile issues / forgot to close / Other); no Store section on workshop cases; 🛠 Repairs sent panel (tick Case Repair lines Done); Magnum case search offers UAT-CAS matches. **8 Dec evening, merged:** Workshop tab WPT tick works after the job card; Bay board has **Magnum (COM)** + **All clients** (084, read only: COM status bays + picked / on the truck / coming back / ⏳ step not yet in COM); Asset Stock shows the same bay cards for every client, All clients incl. Magnum; **🧾 Stock recon** `/stock/recon` (085: CoolerCo vs COM per touched Magnum cooler, matched / timing / flagged, cron `coolerco_recon_day_end` 19:30 UTC = 21:30 SA after the 21:00 COM download, resolve + sign off per warehouse, CSV). **084 + 085 APPLIED on TEST 8 Dec.** UAT recon flags are expected until COM UAT asset data is refreshed (coolerco_uat_assets is a one-off 7 Dec export). **087 APPLIED on TEST 15 Dec (branch `claude/com-routing-level`, not merged):** COM uploads level per warehouse `com_uploads_level` off / routing / all (com_uploads_on kept = level all). Routing level sends only WITHIN PROPOSED TIME, ROUTE TO INFORMATION, ASSET PICKED and OUT OF STOCK (Wanda 15 Dec: warehouse closes OUT OF STOCK); closures and Case Repair lines held (logged com_switch_off). COM users: dropdown per warehouse. Field app: at routing level the driver taps ✅ Completed — close in COM; job card optional (photos). TEST default: GEO set to routing for testing (her choice to confirm). **088 APPLIED on TEST 18 Dec (branch `claude/scan-flow`, not merged):** scan flow per client with warehouse override (`coolerco_scan_flow`: pick_load_store = today and the default / load_store = no pick, the load scan becomes the pick, any cooler of the asked family / store_only = warehouse counts coolers by model onto the truck (`coolerco_route_load_counts`), the store scan (job card delivered barcode) becomes the pick, day-end check `coolerco_route_load_check`). Setup > Scan flow per client (admins). A case that already has a pick keeps the normal flow, so switch the level before the warehouse picks for the day. Field: wrong model at load is refused; wrong model at the store blocks the job card save until the right cooler is scanned. Picking: level badge per route + load count panel on store-only routes. **Next script number: 089** (086 reserved for the production-only empty coolerco_uat_assets stub drafted for her production run; 087 and 088 used). Reserved, not written: **074** out-of-stock scenarios A + B, **075** WPT sent as RTMA_router.
- **Daily COM update (15 Dec):** the daily update from COM is now done by an **Excel query** (Wanda), not the Power Automate download that was planned. The automatic upload to COM is still to do. The 21:30 stock recon still assumes the last COM data of the day is in by 21:00 — adjust the cron if the Excel query runs at another time.
- **Production:** see golden rules. Go-live order (Tiger first, COM pilot later) is in the project doc "START HERE".
- **Clients:** **Magnum** = COM is master (CoolerCo sends COM import files; never writes to `cases` / `assets_live`). **Tiger, Demo, Demo Foods and any client without its own system** = CoolerCo runs the whole cycle (`coolerco_cases`, register tables `coolerco_outlets / _assets / _asset_models`).
- **COM upload rules (proven on COM UAT, 6 Dec):** COM takes the cooler only from the case's **Asset Delivered**; a closure without it fails ("Asset Is Mandatory"). **ASSET PICKED is optional.** Order: WITHIN PROPOSED TIME → case update from the COM view "CoolerCo - Picking update" (exported after WPT) → (ASSET PICKED) → SERVICE COMPLETE / TO REPAIR / issue. One step per case per file; ✓ Done in COM before the next. Templates in `public/com-templates/`. COM uploads switch per warehouse (077): COM updates → 👤 COM users. Details: history sections 17, 21, 23, 24; project doc "COM notification upload - tested spec".
- **Proposed Magnum flow (waiting for Magnum's written OK):** only WPT, case update with the delivered cooler, closure. After the OK: stop queueing ASSET PICKED for Magnum, build the case update from the delivered cooler, "pending in COM" overlay on bay board / Scan.
- **Business rules in force:** one open case per cooler · any field issue on a Delivery / Replacement → cooler comes back and must be scanned at receiving (064/066d) · cancel while on the truck → scan back (067) · Action Required (self-managed) = cancel or reschedule (new case with parent) (059) · Repair at store failed → Action Required, no automatic Replacement (059) · SLA classes A 8 / B 16 / C 24 / D 48 / E 72 working hours, Mon–Fri 08–17 SA time, from logging (050/068) · drivers and technicians may read every client on their routes (071) · supervisor can office-close COM cases → COM line queued (072).
- **Test logins (TEST / UAT):** Wanda's own login for Magnum; `sup.gauteng@demo.coolerco.test` (supervisor) and `stock.gauteng@demo.coolerco.test` (picking / loading): both linked to WH-DM-JHB **and JHB** since 7 Dec, so they see all clients incl. Magnum (undo = delete their JHB rows in `coolerco_user_access`), `dmd001` / `dmt001` (field slots DEMOGTD1 / DEMOGTT1). Passwords only in files sent to Wanda.
- **Known open items:** **TO DO (important): 327 coolers where local code ≠ SAP number in `assets_live`** (29,517 same, 2,824 local code only, 0 SAP only; TEST copy 7 Dec) — build a list (Case flags / Excel) so they can be corrected in COM · COM UAT portal users differ from production: Gauteng = **RTMAGTWH** in UAT (RTMAWH2Gauteng is production only); RTMAPEWS1 and RTMAPED1 exist in UAT; JHB defaults set to RTMAGTWH on 7 Dec · UAT coolers (AST-2015…) are not in `assets_live`, so job cards may say "not found" · F5 / F6 / F13 decisions · Resend DNS in Netlify DNS · users + roles per warehouse before production (no access row = sees nothing on scoped pages).
- **Pages added after section 4 was written (one line each):** `/cases/new` New case · `/cases/action-required` Action desk + 📥 Expected back · `/cases/calendar` · `/cases/flags` · `/com-updates` (⬆ COM uploads, 👤 COM users) · `/crew` Field crew · `/test-routes` · `/audits` · `/wms/bays` Bay board · `/wms/labels` · `/users` · `/inbox` · Field app tiles: My trip, 🚚 Load truck, 📦 Picking, ⭐ My board, 🔍 Asset audit.

---

## 7. Script index (all in `supabase/`, each with a rollback; details in `CLAUDE-history.md`)

| # | What it adds |
|---|---|
| 001–005 | Stock view, case search, locations / families, customer portal + CoolerCo cases, scrap bay, read-only picking / repair windows (section 3 above) |
| 006 | Portal duplicate check (open cases on the store) |
| 007–009 | Concessionaire (ROP) portal, asset base, POS-facing case types only |
| 010, 012, 013 | COM Asset Touch from bay scans, scan report, wrong-area exceptions |
| 014, 015 | Open case · asset at POS; closure discrepancies |
| 016–019 | Clients, roles, priority, notifications queue, feedback, symptoms, one open case per asset, customer queries, Inbox |
| 020a/b/c | TEST copy from production (read-only export on prod, fdw + cron on TEST) |
| 021, 022 | Case flags (repeat workshop repairs, duplicates); case actions (Open in COM, cancel CoolerCo case) |
| 023–027 | Asset labels, picking (writes RouteIQ prep on TEST), portal my details, users & roles, pick overrides |
| 028 | `coolerco_all_cases` (COM + CoolerCo in one view) |
| 029 | GPS tracking switches (all off) |
| 030a/b | Routing tables in the TEST copy |
| 031–033 | Field app stop events + job cards, service result, route events + POS reports |
| 034–037 | Route crew + slots + logins, test routes, slot details, ⭐ field board |
| 038, 039 | Case rules engine + asset movements + COM update queue; COM file asset refs + routing lines |
| 040 | Case calendar (SLA follow-up) |
| 041, 044, 049 | Client split + Demo client, scope remaining tables, Magnum guard |
| 042 | Portal "My store" |
| 043 | Close open tables (RLS) — TEST done, production after hours |
| 048 | TEST only: Demo Foods + 65 demo cases |
| 050–053 | SLA classes A–D + New case + portal for self-managed clients; ROP portal own cases; full address + GPS; model catalogue |
| 054–056 | Demo clients on test routes; outlet edit + portal link; regions → reps, Magnum store fixes → RouteIQ |
| 057–059 | Client picking; office close + client cancel; Action Required desk + region alerts |
| 060, 060b | Asset audits (+ TEST demo sightings) |
| 061, 062 | Portal for self-managed clients; stock drill-down |
| 063, 064 | COM uploads on COM templates + COM users; expected returns (scan back) |
| 065, 066, 066b–d | Cooler sticker `/k/<token>`; bay board + receiving + truck; TEST demo coolers; truck / receive / return-scan fixes |
| 067 | Cancel while on the truck → scan back |
| 068 | Light repair SLA class E |
| 069 | 🚚 Load truck scan |
| 070 | TEST only: COM UAT coolers + 16 UAT cases |
| 071 | Drivers / technicians read all clients on their routes |
| 072 | Supervisor office-closes COM cases (queues the COM line) |
| 073 | Route → WPT trigger fix, routed-to = slot COM user |
| 076 | Closure waits for the case update; picked cooler for UAT cases |
| 077 | COM uploads switch per warehouse |
| 078–080 | Router To alone for Removal / Repair; case progress + JHB pin; TEST: UAT cooler barcodes |
| 081 | Job card fault / repair codes (COM repair names) + SmartSpares spares |
| 082, 083 | Workshop candidates UAT first; workshop job card on the phone (stop optional) |
| 084, 085 | Magnum bay board (read only); stock recon CoolerCo vs COM + day-end schedule |

Not in GitHub: 011 (never made), 045–047 and 036b / 048b (TEST demo data and logins, sent to Wanda only). Reserved: 074, 075.
