// job-card-save · script 088 · TEST first (17 Dec 2026)
// For each completed field job card queued in coolerco_job_card_files:
//   1. make one PDF (case details, assets, work done, photos, signature) → private bucket coolerco-job-cards
//   2. if the destination is switched on and the drive is connected, save it to
//      <top folder>/<Responsible Ordering Party>/<yyyy-mm>/<case number>.pdf  (OneDrive, Microsoft Graph)
// Called every few minutes by cron (088b) or by hand. Safe to call twice: each step checks what is already done.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb, PDFFont, PDFPage } from "npm:pdf-lib@1.17.1";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const PDF_BUCKET = "coolerco-job-cards";
const PHOTO_BUCKET = "coolerco-cases";
const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPE = "offline_access Files.ReadWrite User.Read";
const BATCH = 10;

// ── small helpers ─────────────────────────────────────────────────────────
const ansi = (s: unknown) => String(s ?? "")
  .replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, "-").replace(/→/g, "->").replace(/…/g, "...")
  .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
const sast = (iso?: string | null) => iso ? new Date(iso).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" }) : "";
const month = (iso?: string | null) => {
  const d = new Date(iso || Date.now());
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit" }).formatToParts(d);
  return `${p.find(x => x.type === "year")!.value}-${p.find(x => x.type === "month")!.value}`;
};
// OneDrive names may not hold " * : < > ? / \ | and may not end in a dot or space
const driveName = (s: string) => ansi(s).replace(/["*:<>?/\\|#%]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "") || "Unknown";
const norm = (s: string) => ansi(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const enc = (path: string) => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");

// ── PDF ───────────────────────────────────────────────────────────────────
type Ctx = { doc: PDFDocument; page: PDFPage; y: number; f: PDFFont; b: PDFFont };
const W = 595.28, H = 841.89, M = 36;

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of ansi(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(t, size) <= width) line = t;
      else { if (line) out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}
function ensure(c: Ctx, need: number) {
  if (c.y - need < M + 20) { c.page = c.doc.addPage([W, H]); c.y = H - M; }
}
function heading(c: Ctx, t: string) {
  ensure(c, 26); c.y -= 8;
  c.page.drawText(ansi(t), { x: M, y: c.y - 11, size: 11, font: c.b, color: rgb(0.1, 0.2, 0.4) });
  c.y -= 15;
  c.page.drawLine({ start: { x: M, y: c.y }, end: { x: W - M, y: c.y }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) });
  c.y -= 4;
}
function pairs(c: Ctx, rows: [string, unknown][]) {
  const colW = (W - 2 * M) / 2, lw = 92;
  const items = rows.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "");
  for (let i = 0; i < items.length; i += 2) {
    const pair = items.slice(i, i + 2);
    const lines = pair.map(([, v]) => wrap(String(v), c.f, 8.5, colW - lw - 8));
    const h = Math.max(...lines.map(l => l.length)) * 11 + 3;
    ensure(c, h);
    pair.forEach(([k], j) => {
      const x = M + j * colW;
      c.page.drawText(ansi(k), { x, y: c.y - 9, size: 8, font: c.b, color: rgb(0.35, 0.35, 0.35) });
      lines[j].forEach((ln, n) => c.page.drawText(ln, { x: x + lw, y: c.y - 9 - n * 11, size: 8.5, font: c.f }));
    });
    c.y -= h;
  }
}
function para(c: Ctx, text: string) {
  for (const ln of wrap(text, c.f, 8.5, W - 2 * M)) { ensure(c, 11); c.page.drawText(ln, { x: M, y: c.y - 9, size: 8.5, font: c.f }); c.y -= 11; }
}
async function download(path?: string | null): Promise<Uint8Array | null> {
  if (!path) return null;
  const { data, error } = await sb.storage.from(PHOTO_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}
async function embed(doc: PDFDocument, bytes: Uint8Array | null) {
  if (!bytes) return null;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  try { return isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes); } catch { return null; }
}

async function makePdf(card: any, kase: any): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  const c: Ctx = { doc, page: doc.addPage([W, H]), y: H - M, f, b };
  const type = card.case_type || kase?.case_type || "";
  const title = /deliver|replace|remov|collect|receive|prepare/i.test(type) ? "Delivery Note" : "Job Card";
  const caseNo = kase?.com_case_number || card.case_number || "";
  doc.setTitle(`${title} ${caseNo}`); doc.setCreator("CoolerCo"); doc.setProducer("CoolerCo");

  c.page.drawText(title, { x: M, y: c.y - 18, size: 18, font: b });
  const right = ansi(caseNo);
  c.page.drawText(right, { x: W - M - b.widthOfTextAtSize(right, 11), y: c.y - 16, size: 11, font: b });
  c.y -= 30;

  heading(c, "Service");
  pairs(c, [
    ["Case number", caseNo], ["Service type", type],
    ["Result", card.service_result ? String(card.service_result).replace(/_/g, " ") : card.outcome], ["Completed", sast(card.completed_at)],
    ["Driver", card.driver_username], ["Warehouse", kase?.warehouse_workshop],
  ]);
  heading(c, "Location");
  pairs(c, [
    ["Point of sale", kase?.point_of_sale], ["Local code", card.pos_local_code || kase?.pos_local_code],
    ["Concessionaire", kase?.responsible_ordering_party], ["Address", kase?.address],
  ]);
  heading(c, "Assets");
  pairs(c, [
    ["Delivered", card.delivered_barcode], ["Removed", card.removed_barcode], ["Repaired", card.repaired_barcode],
    ["Planned", card.swapped ? card.planned_barcode : null], ["Swap", card.swap_note],
    ["Requested base", kase?.requested_product_base], ["Condition", kase?.requested_asset_condition],
  ]);
  const spares = Array.isArray(card.spares) && card.spares.length ? card.spares.map((s: any) => `${s.qty || 1} x ${s.name}`).join(", ") : null;
  const repairs = Array.isArray(card.repairs) && card.repairs.length ? card.repairs.map((r: any) => r.name).join(", ") : null;
  if (card.work_done || card.repair_details || spares || repairs || card.fault_name) {
    heading(c, "Work done");
    pairs(c, [["Fault", card.fault_name], ["Repairs", repairs], ["Spare parts", spares]]);
    if (card.repair_details) para(c, `Repair: ${card.repair_details}`);
    if (card.work_done) para(c, `Notes: ${card.work_done}`);
  }

  const photos = (await Promise.all((card.photo_paths || []).map((p: string) => download(p).then(x => embed(doc, x))))).filter(Boolean) as any[];
  if (photos.length) {
    heading(c, "Photos");
    const gap = 10, cw = (W - 2 * M - 2 * gap) / 3, ch = 140;
    for (let i = 0; i < photos.length; i += 3) {
      ensure(c, ch + 16);
      photos.slice(i, i + 3).forEach((img, j) => {
        const x = M + j * (cw + gap);
        const s = Math.min(cw / img.width, ch / img.height);
        const w = img.width * s, h = img.height * s;
        c.page.drawImage(img, { x: x + (cw - w) / 2, y: c.y - 4 - ch + (ch - h) / 2, width: w, height: h });
        c.page.drawText(`Photo ${i + j + 1}`, { x, y: c.y - ch - 14, size: 7.5, font: f, color: rgb(0.4, 0.4, 0.4) });
      });
      c.y -= ch + 18;
    }
  }

  heading(c, "Received by");
  pairs(c, [["Name", card.customer_name || card.received_by_name], ["Phone", card.received_by_phone]]);
  const sig = await embed(doc, await download(card.signature_path));
  if (sig) {
    ensure(c, 70);
    const s = Math.min(200 / sig.width, 60 / sig.height);
    c.page.drawImage(sig, { x: M, y: c.y - 62, width: sig.width * s, height: sig.height * s });
    c.y -= 66;
  } else if (card.signature_refusal_reason) {
    para(c, `Not signed: ${card.signature_refusal_reason}`);
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(ansi(`CoolerCo job card · ${caseNo} · page ${i + 1} of ${pages.length}`), { x: M, y: 20, size: 7, font: f, color: rgb(0.5, 0.5, 0.5) }));
  return await doc.save();
}

// ── OneDrive (Microsoft Graph, signed in as Wanda) ──────────────────────────
async function accessToken(): Promise<string | null> {
  const id = Deno.env.get("ONEDRIVE_CLIENT_ID"), secret = Deno.env.get("ONEDRIVE_CLIENT_SECRET");
  if (!id || !secret) return null;
  const { data: auth } = await sb.from("coolerco_drive_auth").select("refresh_token").eq("provider", "onedrive").maybeSingle();
  if (!auth?.refresh_token) return null;
  const r = await fetch("https://login.microsoftonline.com/consumers/oauth2/v2.0/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "refresh_token", refresh_token: auth.refresh_token, scope: SCOPE }),
  });
  const j = await r.json();
  if (!r.ok) {
    await sb.from("coolerco_drive_auth").update({ last_error: `${j.error}: ${String(j.error_description || "").slice(0, 300)}`, updated_at: new Date().toISOString() }).eq("provider", "onedrive");
    throw new Error(`OneDrive sign-in failed (${j.error}). Connect the drive again.`);
  }
  if (j.refresh_token) await sb.from("coolerco_drive_auth").update({ refresh_token: j.refresh_token, last_error: null, updated_at: new Date().toISOString() }).eq("provider", "onedrive");
  return j.access_token;
}
async function g(token: string, path: string, init: RequestInit = {}) {
  return await fetch(`${GRAPH}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) } });
}
async function ensureFolder(token: string, parent: string, name: string): Promise<{ path: string; created: boolean }> {
  const path = `${parent}/${name}`;
  const got = await g(token, `/me/drive/root:/${enc(path)}`);
  if (got.ok) return { path, created: false };
  if (got.status !== 404) throw new Error(`OneDrive folder check failed (${got.status})`);
  const r = await g(token, `/me/drive/root:/${enc(parent)}:/children`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
  });
  if (!r.ok && r.status !== 409) throw new Error(`OneDrive could not make folder ${name} (${r.status})`);
  return { path, created: r.ok };
}
// The top folder can be written as a path ("Documents/Job cards") or as a OneDrive share link to the folder.
async function resolveTop(token: string, v: unknown): Promise<string> {
  const raw = String(v || "Job cards").trim();
  if (!/^https:\/\//i.test(raw)) return raw.replace(/^\/+|\/+$/g, "");
  const share = "u!" + btoa(raw).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
  const r = await g(token, `/shares/${share}/driveItem?$select=name,parentReference,folder`);
  if (!r.ok) throw new Error(`Top folder link could not be opened (${r.status})`);
  const j = await r.json();
  if (!j.folder) throw new Error("Top folder link is not a folder");
  const parent = String(j.parentReference?.path || "").replace(/^\/drives?(\/[^/]+)?\/root:?/, "");
  if (j.parentReference?.path === undefined) throw new Error("Top folder link is not in this OneDrive; write the folder path instead");
  return `${parent}/${j.name}`.replace(/^\/+/, "");
}
const partyCache = new Map<string, string>();
let aliasCache: Map<string, string> | null = null; // 088d: ordering party -> folder name
async function partyFolder(token: string, top: string, party: string): Promise<{ name: string; created: boolean }> {
  if (!partyCache.size) {
    const r = await g(token, `/me/drive/root:/${enc(top)}:/children?$select=name,folder&$top=999`);
    if (r.status === 404) throw new Error(`Top folder "${top}" not found in OneDrive`);
    if (!r.ok) throw new Error(`OneDrive list failed (${r.status})`);
    for (const it of (await r.json()).value || []) if (it.folder) partyCache.set(norm(it.name), it.name);
  }
  if (!aliasCache) {
    const { data } = await sb.from("coolerco_job_card_folder_alias").select("ordering_party,folder_name");
    aliasCache = new Map((data || []).map((a: any) => [norm(a.ordering_party), a.folder_name]));
  }
  const hit = partyCache.get(norm(aliasCache.get(norm(party)) || party));
  if (hit) return { name: hit, created: false };
  const name = driveName(party);
  const made = await ensureFolder(token, top, name);
  partyCache.set(norm(name), name);
  return { name, created: made.created };
}
async function tellNewFolder(party: string, folderPath: string, to: string | null) {
  const { data } = await sb.from("coolerco_job_card_new_folders").insert({ ordering_party: party, folder_path: folderPath }).select("id").single();
  const key = Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("RESEND_FROM");
  if (!to || !key || !from) return;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: `New job card folder: ${party}`,
      text: `CoolerCo made a new job card folder in OneDrive:\n\n${folderPath}\n\nShare it with ${party} so they can see their job cards.` }),
  });
  if (r.ok && data) await sb.from("coolerco_job_card_new_folders").update({ emailed: true }).eq("id", data.id);
}

// ── run ────────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method !== "POST" && req.method !== "GET") return new Response("Not allowed", { status: 405 });
  const { data: dest } = await sb.from("coolerco_job_card_destination").select("*").eq("id", 1).maybeSingle();
  // One-off test save: {"test_job_card_id": "...", "test_folder": "optional folder name"} saves only that job card,
  // even while saving is off, with "TEST - " in front of the file name.
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  let testId = typeof body.test_job_card_id === "string" ? body.test_job_card_id : null;
  if (testId) { // a test needs the current one-time key from coolerco_drive_auth, so nobody else can force a save
    const { data: a } = await sb.from("coolerco_drive_auth").select("connect_state,connect_state_expires").eq("provider", "onedrive").maybeSingle();
    const ok = a?.connect_state && body.test_key === a.connect_state && new Date(a.connect_state_expires) > new Date();
    if (!ok) return Response.json({ error: "Test key missing or expired" }, { status: 403 });
  }
  const testFolder = testId && typeof body.test_folder === "string" && body.test_folder.trim() ? driveName(body.test_folder) : null;
  let q = sb.from("coolerco_job_card_files").select("*");
  q = testId ? q.eq("job_card_id", testId) : q.or("status.eq.pending,status.eq.pdf_made,and(status.eq.failed,attempts.lt.5)");
  const { data: rows, error } = await q.order("created_at").limit(testId ? 1 : BATCH);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let token: string | null = null, tokenErr: string | null = null;
  const wantDrive = !!dest?.enabled || !!testId;
  if (wantDrive && (rows || []).length) { try { token = await accessToken(); } catch (e) { tokenErr = String((e as Error).message); } }

  const done: any[] = [];
  let top = "";
  for (const row of rows || []) {
    const now = new Date().toISOString();
    try {
      const { data: card } = await sb.from("coolerco_field_job_cards").select("*").eq("id", row.job_card_id).maybeSingle();
      if (!card || card.outcome !== "completed") {
        await sb.from("coolerco_job_card_files").update({ status: "skipped", last_error: "Job card not found or not completed", updated_at: now }).eq("id", row.id);
        continue;
      }
      const { data: kase } = await sb.from("coolerco_all_cases").select("*").eq("case_number", card.case_number).limit(1).maybeSingle();
      const party = kase?.responsible_ordering_party || "No ordering party";
      const caseNo = kase?.com_case_number || card.case_number || card.id;
      let pdfPath = row.pdf_path, bytes: Uint8Array | null = null;
      if (!pdfPath) {
        bytes = await makePdf(card, kase);
        pdfPath = `${driveName(caseNo)}/${card.id}.pdf`;
        const up = await sb.storage.from(PDF_BUCKET).upload(pdfPath, bytes, { contentType: "application/pdf", upsert: true });
        if (up.error) throw new Error(`PDF store failed: ${up.error.message}`);
        await sb.from("coolerco_job_card_files").update({ status: "pdf_made", pdf_path: pdfPath, pdf_bytes: bytes.length, ordering_party: party, case_number: card.case_number, last_error: null, updated_at: now }).eq("id", row.id);
      }
      if (!wantDrive) { done.push({ case: caseNo, status: "pdf_made" }); continue; }
      // Only concessionaires get OneDrive folders. Warehouses and workshops (names ending WH or WS) keep the PDF in CoolerCo only.
      if (!testId && /\s(WH|WS)$/i.test(String(party).trim())) {
        await sb.from("coolerco_job_card_files").update({ status: "skipped", last_error: "Warehouse or workshop: PDF kept in CoolerCo, no OneDrive folder", updated_at: now }).eq("id", row.id);
        done.push({ case: caseNo, status: "skipped", reason: "warehouse or workshop" }); continue;
      }
      if (!token) throw new Error(tokenErr || "OneDrive is not connected yet");
      if (!bytes) {
        const dl = await sb.storage.from(PDF_BUCKET).download(pdfPath);
        if (dl.error || !dl.data) throw new Error("Stored PDF not found");
        bytes = new Uint8Array(await dl.data.arrayBuffer());
      }
      if (!top) top = await resolveTop(token, dest.top_folder);
      const pf = testFolder ? { name: testFolder, created: (await ensureFolder(token, top, testFolder)).created } : await partyFolder(token, top, party);
      if (pf.created && !testFolder) await tellNewFolder(party, `${top}/${pf.name}`, dest.notify_email);
      const mf = await ensureFolder(token, `${top}/${pf.name}`, month(card.completed_at));
      const file = `${mf.path}/${testId ? "TEST - " : ""}${driveName(caseNo)}.pdf`;
      const put = await g(token, `/me/drive/root:/${enc(file)}:/content?@microsoft.graph.conflictBehavior=rename`, {
        method: "PUT", headers: { "content-type": "application/pdf" }, body: bytes,
      });
      const pj = await put.json().catch(() => ({}));
      if (!put.ok) throw new Error(`OneDrive upload failed (${put.status}) ${pj?.error?.code || ""}`);
      const saved = pj.parentReference?.path ? `${String(pj.parentReference.path).replace(/^\/drives?(\/[^/]+)?\/root:?/, "")}/${pj.name}` : file;
      await sb.from("coolerco_job_card_files").update({ status: "saved", dest_path: saved, dest_item_id: pj.id || null, last_error: null, updated_at: now }).eq("id", row.id);
      done.push({ case: caseNo, status: "saved", path: saved });
    } catch (e) {
      await sb.from("coolerco_job_card_files").update({ status: "failed", attempts: (row.attempts || 0) + 1, last_error: String((e as Error).message).slice(0, 500), updated_at: now }).eq("id", row.id);
      done.push({ id: row.id, status: "failed", error: String((e as Error).message) });
    }
  }
  return Response.json({ processed: done.length, drive: wantDrive ? (token ? "connected" : "not connected") : "off", results: done });
});
