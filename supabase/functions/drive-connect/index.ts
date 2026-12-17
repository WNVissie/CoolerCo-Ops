// drive-connect · script 088 · TEST first (17 Dec 2026)
// Connects Wanda's OneDrive once, so job-card-save can save job card PDFs as her.
//   ?s=<one-time start code>  → sends her to Microsoft's own sign-in page
//   ?code=…&state=…           → Microsoft sends her back; CoolerCo keeps the sign-in (server only)
// Needs edge function secrets ONEDRIVE_CLIENT_ID and ONEDRIVE_CLIENT_SECRET (entered by Wanda in Supabase).
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const SCOPE = "offline_access Files.ReadWrite User.Read";
const AUTH = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const redirectUri = () => `${Deno.env.get("SUPABASE_URL")}/functions/v1/drive-connect`;
const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
const page = (title: string, msg: string, status = 200) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 16px;color:#1f2937">
<h2 style="font-size:20px">${esc(title)}</h2><p style="font-size:15px;line-height:1.5">${esc(msg)}</p></body>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const id = Deno.env.get("ONEDRIVE_CLIENT_ID"), secret = Deno.env.get("ONEDRIVE_CLIENT_SECRET");
  if (!id || !secret) return page("Not set up yet", "The OneDrive app details have not been added to CoolerCo yet.", 503);
  const { data: auth } = await sb.from("coolerco_drive_auth").select("*").eq("provider", "onedrive").maybeSingle();
  const stateOk = (s: string | null) => !!s && /^[0-9a-f]{64}$/.test(s) && auth?.connect_state === s && auth?.connect_state_expires && new Date(auth.connect_state_expires) > new Date();

  if (u.searchParams.get("error")) return page("OneDrive not connected", `Microsoft said: ${u.searchParams.get("error_description") || u.searchParams.get("error")}`, 400);

  const code = u.searchParams.get("code");
  if (code) {
    const state = u.searchParams.get("state");
    if (!stateOk(state)) return page("Link expired", "This connect link has expired or was already used. Ask for a new one.", 400);
    const r = await fetch(`${AUTH}/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "authorization_code", code, redirect_uri: redirectUri(), scope: SCOPE }),
    });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) return page("OneDrive not connected", `Microsoft did not accept the sign-in (${j.error || r.status}).`, 400);
    const me = await fetch("https://graph.microsoft.com/v1.0/me?$select=displayName,userPrincipalName", { headers: { authorization: `Bearer ${j.access_token}` } }).then(x => x.json()).catch(() => ({}));
    const name = [me.displayName, me.userPrincipalName].filter(Boolean).join(" · ") || "your Microsoft account";
    await sb.from("coolerco_drive_auth").update({
      refresh_token: j.refresh_token, account_name: name, connected_at: new Date().toISOString(),
      connect_state: null, connect_state_expires: null, last_error: null, updated_at: new Date().toISOString(),
    }).eq("provider", "onedrive");
    // Read the concessionaire folder names under the top folder, so they can be checked against the ordering parties.
    try {
      const { data: dest } = await sb.from("coolerco_job_card_destination").select("top_folder").eq("id", 1).maybeSingle();
      const g = (path: string) => fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { authorization: `Bearer ${j.access_token}` } });
      const raw = String(dest?.top_folder || "Job cards").trim();
      let top = raw.replace(/^\/+|\/+$/g, "");
      if (/^https:\/\//i.test(raw)) {
        const share = "u!" + btoa(raw).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
        const it = await (await g(`/shares/${share}/driveItem?$select=name,parentReference`)).json();
        top = `${String(it.parentReference?.path || "").replace(/^\/drive\/root:?/, "")}/${it.name}`.replace(/^\/+/, "");
      }
      const enc = top.split("/").filter(Boolean).map(encodeURIComponent).join("/");
      const kids = await (await g(`/me/drive/root:/${enc}:/children?$select=name,folder&$top=999`)).json();
      const names = (kids.value || []).filter((x: any) => x.folder).map((x: any) => x.name);
      await sb.from("coolerco_drive_auth").update({ top_folder_path: top, folder_names: names, folders_read_at: new Date().toISOString() }).eq("provider", "onedrive");
    } catch (e) {
      await sb.from("coolerco_drive_auth").update({ last_error: `Folder read: ${String((e as Error).message).slice(0, 300)}` }).eq("provider", "onedrive");
    }
    return page("OneDrive connected", `CoolerCo can now save job cards to the OneDrive of ${name}. You can close this page.`);
  }

  const s = u.searchParams.get("s");
  if (!stateOk(s)) return page("Link expired", "This connect link has expired or was already used. Ask for a new one.", 400);
  const go = new URL(`${AUTH}/authorize`);
  go.search = new URLSearchParams({ client_id: id, response_type: "code", redirect_uri: redirectUri(), response_mode: "query", scope: SCOPE, state: s!, prompt: "select_account" }).toString();
  return Response.redirect(go.toString(), 302);
});
