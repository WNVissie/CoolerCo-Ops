import { useState } from 'react'
import CameraScan, { codeCandidates } from '../components/CameraScan'
import { assetRoles } from './fieldStops'
import { lookupAsset } from './fieldStops'
import { supabase } from '../lib/supabase'

// The assets for one stop, always visible on the trip card:
//   📦 Deliver  = the asset picked & prepared in the warehouse (RouteIQ preparation), else what was requested
//   ↩️ Remove   = the asset to collect at the store
//   🛠 Repair   = the asset to repair
// 📷 Check: the driver scans the asset in front of him → ✅ correct / ⛔ not the planned one.
// The result is kept on the phone (per stop) and pre-fills the job card.
const cleanBase = b => String(b || '').replace(/^\s*[\w-]+\s*-\s*/, '') // "1772 - SLIM VISIMAX III" → "SLIM VISIMAX III"
const key = (stopId, role) => `cc_check:${stopId}:${role}`
export const savedCheck = (stopId, role) => { try { return JSON.parse(localStorage.getItem(key(stopId, role))) } catch { return null } }

// Drivers match the BARCODE and the SAP no on the cooler, not the long AST number (Wanda 7 Dec).
// assets = { AST-... : { bar_code, sap_number, serial_number, local_code, product_base } } loaded with the trip.
export function plannedAssets(s, p, c, assets = {}) {
  const roles = assetRoles(s.case_type)
  const out = []
  const stopAssets = (s.asset_barcodes || []).map((b, i) => ({ code: b, base: s.asset_product_bases?.[i] }))
  const info = ast => (ast && assets[ast]) || {}
  if (roles.includes('delivered')) {
    const ast = p?.selected_asset_name || null, a = info(ast)
    const bar = p?.selected_bar_code || a.bar_code || null
    if (bar || ast) out.push({ role: 'delivered', code: bar, name: ast, sap: a.sap_number || null, local: p?.selected_local_code || a.local_code, serial: a.serial_number,
      base: p.selected_product_base || a.product_base || c?.requested_product_base, condition: p.selected_condition, branding: p.selected_branding, prep: p })
    else out.push({ role: 'delivered', code: null, base: c?.requested_product_base || s.asset_product_bases?.[0], notPicked: true, asset: c?.asset_delivered })
  }
  const pickedBar = out[0]?.code
  const pick = ast => {
    const r = stopAssets.find(x => x.code && x.code !== pickedBar)
    if (ast) { const a = info(ast); return { code: a.bar_code || r?.code || null, name: ast, sap: a.sap_number || null, local: a.local_code || null, serial: a.serial_number, base: a.product_base || r?.base } }
    return { code: r?.code || null, base: r?.base }
  }
  if (roles.includes('removed')) out.push({ role: 'removed', ...pick(c?.asset_removed), asset: c?.asset_removed })
  if (roles.includes('repaired')) out.push({ role: 'repaired', ...pick(c?.asset_repaired), asset: c?.asset_repaired })
  return out
}

const LABEL = { delivered: ['📦', 'Deliver'], removed: ['↩️', 'Remove'], repaired: ['🛠', 'Repair'] }

export default function StopAssets({ stop, prep, kase, assets, level }) {
  const list = plannedAssets(stop, prep, kase, assets)
  const [checks, setChecks] = useState(() => Object.fromEntries(list.map(a => [a.role, savedCheck(stop.id, a.role)])))
  const [cam, setCam] = useState(null)
  const [busy, setBusy] = useState(null)
  const [typing, setTyping] = useState(null) // role being typed (no barcode to scan - Wanda 7 Dec)
  const [typed, setTyped] = useState('')
  if (!list.length) return null

  const check = async (a, raw) => {
    setBusy(a.role)
    const keys = codeCandidates(raw)
    const found = (await lookupAsset(raw).catch(() => ({}))).asset
    const ids = new Set([...keys, found?.bar_code, found?.name, found?.local_code, found?.sap_number].filter(Boolean).map(String))
    const want = [a.code, a.name, a.sap, a.local].filter(Boolean).map(String)
    let ok = want.length ? want.some(w => ids.has(w)) : null
    // 🔁 088: nothing picked at "Load and store" / "Store only" -> check the model against the case (silent without 088)
    if (ok === null && a.notPicked && (level === 'load_store' || level === 'store_only') && stop.case_number) {
      const { data } = await supabase.rpc('coolerco_scan_flow_model_check', { p_case: stop.case_number, p_code: found?.bar_code || keys[0] || raw }).catch(() => ({}))
      if (data && typeof data.ok === 'boolean') ok = data.ok
    }
    const res = { code: found?.bar_code || keys[0] || raw, name: found?.name, base: found?.product_base, ok, at: Date.now() }
    localStorage.setItem(key(stop.id, a.role), JSON.stringify(res))
    setChecks(c => ({ ...c, [a.role]: res })); setBusy(null)
    navigator.vibrate?.(ok === false ? [200, 80, 200] : 60)
  }

  return (
    <div className="f-assets">
      {list.map(a => {
        const [ico, lbl] = LABEL[a.role], ck = checks[a.role]
        return (
          <div key={a.role} className={`f-asset ${ck?.ok === true ? 'ok' : ck?.ok === false ? 'bad' : ''}`}>
            <div className="f-asset-main">
              <small>{ico} {lbl}</small>
              {a.code ? <b className="mono">{a.code}</b>
                : a.name ? <b className="mono" style={{ fontSize: 12 }}>{a.name}</b>
                : <b className="text3">{a.role === 'delivered' ? 'Not picked yet' : 'No barcode on the stop'}</b>}
              {(a.local || a.sap) && <span className="f-asset-sap">SAP no <b className="mono">{a.local || a.sap}</b></span>}
              {a.name && !a.code && <span className="text3" style={{ fontSize: 11 }}>No barcode on record — match the asset number</span>}
              <span>{cleanBase(a.base) || '—'}{a.condition ? ` · ${a.condition}` : ''}{a.branding ? ` · ${a.branding}` : ''}</span>
              {a.prep && <span className="f-asset-prep">{a.prep.picked ? '✓' : '○'} Picked {a.prep.rtw ? '✓' : '○'} RTW {a.prep.packed ? '✓' : '○'} Packed</span>}
              {a.notPicked && (level === 'store_only'
                ? <span className="f-asset-prep">📦 Store only: scan the cooler you deliver. It must be a {cleanBase(a.base) || 'cooler of the asked model'}.</span>
                : level === 'load_store'
                  ? <span className="f-asset-prep">🔁 Load and store: any {cleanBase(a.base) || 'cooler of the asked model'}. Scan it at load.</span>
                  : <span className="f-asset-warn">⚠ Warehouse has not picked an asset for this case</span>)}
              {ck && (
                <span className={`f-asset-check ${ck.ok === true ? 'ok' : ck.ok === false ? 'bad' : ''}`}>
                  {ck.ok === true ? (a.notPicked ? '✅ Right model scanned' : '✅ Correct asset scanned') : ck.ok === false ? `⛔ Scanned ${ck.code}${ck.base ? ` (${cleanBase(ck.base)})` : ''} — ${a.notPicked ? 'not the asked model' : 'not the planned asset'}` : `📷 Scanned ${ck.code}${ck.base ? ` (${cleanBase(ck.base)})` : ''}`}
                </span>
              )}
            </div>
            <div className="f-asset-btns">
              <button className="btn btn-ghost btn-sm f-asset-scan" disabled={busy === a.role} onClick={() => setCam(a)}>{busy === a.role ? '…' : ck ? '📷 Again' : '📷 Check'}</button>
              <button className="btn btn-ghost btn-sm" title="No barcode to scan? Type the barcode or SAP no" onClick={() => { setTyping(typing === a.role ? null : a.role); setTyped('') }}>⌨ Type</button>
            </div>
            {typing === a.role && (
              <form className="f-asset-type" onSubmit={e => { e.preventDefault(); const t = typed.trim(); if (!t) return; setTyping(null); setTyped(''); check(a, t) }}>
                <input className="field-ctrl" autoFocus value={typed} onChange={e => setTyped(e.target.value)} placeholder="Barcode or SAP no" enterKeyHint="go" autoComplete="off" />
                <button className="btn btn-primary btn-sm" type="submit">Check</button>
              </form>)}
          </div>
        )
      })}
      {cam && <CameraScan onClose={() => setCam(null)} onResult={t => { const a = cam; setCam(null); check(a, t) }} />}
    </div>
  )
}
