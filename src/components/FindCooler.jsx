import { useState } from 'react'
import CameraScan, { codeCandidates } from './CameraScan'
import { supabase } from '../lib/supabase'
import { printLabel, printLabelDirect, printCoolerStickers, isIphone } from '../lib/labels'

// 🔎 Find a cooler → print its barcode label and / or its cooler sticker (script 065). Any client the user may see.
// Barcode label = the barcode in a QR + the number (reps' Magnum apps read it).
// Cooler sticker = QR that opens the store the cooler stands at now (customer reports a fault on that cooler).
export default function FindCooler({ tape }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState(null)
  const [cam, setCam] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  async function find(raw) {
    const keys = [...new Set([raw.trim(), ...codeCandidates(raw)])].filter(Boolean).slice(0, 4)
    if (!keys.length) return
    setBusy(true); setMsg(null); setRows(null)
    const list = keys.map(k => k.replace(/[,()]/g, '')).join(',')
    const [all, local] = await Promise.all([
      supabase.from('coolerco_all_assets').select('source,client_code,asset_number,bar_code,serial_number,model,status,location_type,location_name')
        .or(`asset_number.in.(${list}),bar_code.in.(${list}),serial_number.in.(${list})`).limit(10),
      supabase.from('assets_live').select('name,bar_code,serial_number,product_variant,asset_status,asset_location,assign_account')
        .in('local_code', keys).limit(5),
    ])
    setBusy(false)
    if (all.error) return setMsg({ bad: true, t: all.error.message })
    const seen = new Set()
    const out = [...(all.data || []),
      ...(local.data || []).map(a => ({ source: 'COM', client_code: 'MAGNUM', asset_number: a.name, bar_code: a.bar_code, serial_number: a.serial_number,
        model: a.product_variant, status: a.asset_status, location_type: a.asset_location, location_name: a.assign_account }))]
      .filter(r => !seen.has(r.client_code + r.asset_number) && seen.add(r.client_code + r.asset_number))
    setRows(out)
    if (!out.length) setMsg({ bad: true, t: `No cooler found for “${raw.trim()}”.` })
  }

  const asLabel = r => ({ name: r.asset_number, bar_code: r.bar_code || r.asset_number, local_code: r.serial_number, product_variant: r.model, warehouse: r.location_type === 'Location' || r.location_type === 'Outlet' ? '' : r.location_name })
  async function barcode(r, direct) {
    try {
      await (direct ? printLabelDirect(asLabel(r), tape) : printLabel(asLabel(r), tape))
      if (r.client_code === 'MAGNUM') supabase.rpc('coolerco_label_mark', { p_assets: [r.asset_number], p_action: 'printed', p_reason: 'never_labelled' }).then(() => {}, () => {})
      else supabase.rpc('coolerco_register_label_set', { p_client: r.client_code, p_asset: r.asset_number }).then(() => {}, () => {})
      setMsg({ t: `🏷 Barcode ${r.bar_code || r.asset_number} sent to print.` })
    } catch (e) { setMsg({ bad: true, t: String(e.message || e) }) }
  }
  async function sticker(r, direct) {
    try {
      await printCoolerStickers(r.client_code, [{ asset: r.asset_number, barcode: r.bar_code || r.asset_number, model: r.model }], { direct, tape })
      setMsg({ t: `🧊 Cooler sticker for ${r.bar_code || r.asset_number} sent to print.` })
    } catch (e) { setMsg({ bad: true, t: String(e.message || e) }) }
  }
  const atStore = r => r.location_type === 'Location' || r.location_type === 'Outlet'

  return (
    <details className="sec" open>
      <summary>🔎 Find a cooler · print its barcode or cooler sticker</summary>
      <div className="sec-body">
        <form className="filters" style={{ gap: 6 }} onSubmit={e => { e.preventDefault(); find(q) }}>
          <input className="field-ctrl" style={{ flex: 1, minWidth: 160 }} value={q} onChange={e => setQ(e.target.value)} placeholder="Scan or type barcode, AST no., local code or serial" aria-label="Cooler" />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCam(true)}>📷 Scan</button>
          <button className="btn btn-primary btn-sm" disabled={busy || !q.trim()}>{busy ? 'Finding…' : 'Find'}</button>
        </form>
        {msg && <div className={`form-msg ${msg.bad ? 'error' : 'success'}`}>{msg.t}</div>}
        {(rows || []).map(r => (
          <div key={r.client_code + r.asset_number} className="pick-cand">
            <div style={{ minWidth: 0 }}>
              <div className="mono"><b>{r.bar_code || r.asset_number}</b> <span className="text3">{r.asset_number !== r.bar_code ? r.asset_number : ''} {r.serial_number || ''}</span></div>
              <div className="text3 trunc" style={{ fontSize: 10.5 }}>{r.model} · {r.status}</div>
              <div className="text3 trunc" style={{ fontSize: 10.5 }}>{atStore(r) ? '🏪' : '🏭'} {r.location_name || r.location_type}{r.client_code !== 'MAGNUM' ? ` · ${r.client_code}` : ''}</div>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => barcode(r, !isIphone())} title="Barcode label: QR = the barcode number + the number in text">🏷 Barcode</button>
              <button className="btn btn-ghost btn-sm" onClick={() => sticker(r, !isIphone())} title="Cooler sticker: QR opens the store the cooler stands at now">🧊 Sticker</button>
              {!isIphone() && <button className="btn btn-ghost btn-sm" onClick={() => { barcode(r, false); sticker(r, false) }} title="Phone: share both to the Brother app · PC: download both images">📲</button>}
            </div>
          </div>))}
        <div className="text3" style={{ fontSize: 10.5, marginTop: 6 }}>🏷 Barcode = for scanning (reps, warehouse). 🧊 Sticker = for the store: scanning it opens that store&rsquo;s portal with this cooler chosen. Coolers that already have a barcode only need the sticker.</div>
        {cam && <CameraScan onClose={() => setCam(false)} onResult={t => { setCam(false); const c = codeCandidates(t)[0] || t; setQ(c); find(c) }} />}
      </div>
    </details>
  )
}
