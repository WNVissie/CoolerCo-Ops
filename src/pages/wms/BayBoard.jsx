import { useState, useEffect, useMemo, useRef } from 'react'
import Topbar from '../../components/Topbar'
import CameraScan, { codeCandidates } from '../../components/CameraScan'
import TapePicker, { useTape } from '../../components/TapePicker'
import { useClientScope } from '../../components/ClientScope'
import { supabase } from '../../lib/supabase'
import { num, WAREHOUSES, WH_NAMES } from '../../lib/helpers'
import { Link } from 'react-router-dom'
import { printLabelDirect, printCoolerStickers, isIphone } from '../../lib/labels'

// 🏭 Bay board (script 066) — where every cooler of a self-managed client (Demo / Tiger) is RIGHT NOW, by bay.
// Live: refreshes every 15 s; a cooler that moved since the last look glows. 📥 Receive = scan a cooler in at the warehouse
// (a collected cooler leaves the truck: repair bay when a repair case is open, else receiving). 🔎 Check = where is it,
// is it free for a case. 🖨 Scan sheet = an A4 "warehouse floor" with a QR per cooler, to demo scanning without real coolers.
export const BAYS = [
  { key: 'receiving', icon: '🔴', label: 'Receiving', hint: 'arrived, not checked yet' },
  { key: 'repair', icon: '🟠', label: 'Repair bay', hint: 'awaiting / in repair — not available' },
  { key: 'rtw', icon: '🟢', label: 'Ready to work', hint: 'free to pick' },
  { key: 'loading', icon: '🔵', label: 'Loading', hint: 'picked for a route' },
  { key: 'truck', icon: '🚚', label: 'On the truck', hint: 'collected, on its way back' },
  { key: 'branding', icon: '🟡', label: 'Branding', hint: 'to be branded' },
  { key: 'scrap', icon: '⚫', label: 'Scrap', hint: 'to be scrapped' },
]
const REFRESH = 15000
const MAX_TILES = 60 // per bay; a COM warehouse has thousands of coolers
const FILTERS = [
  { key: 'model', icon: '🧊', label: 'Model' },
  { key: 'condition', icon: '⭐', label: 'Condition' },
  { key: 'branding', icon: '🎨', label: 'Branding' },
  { key: 'status', icon: '🔖', label: 'Status' },
]
const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

export default function BayBoard() {
  const scope = useClientScope()
  // Magnum (COM) coolers come from COM (script 084, read only) with what CoolerCo knows that COM doesn't show yet;
  // "All clients" = the clients CoolerCo runs + Magnum for the chosen warehouse.
  const own = (scope.clients || []).filter(c => c.code !== 'MAGNUM')
  const clients = [...(scope.ready && !scope.blocked ? [{ code: 'MAGNUM', name: 'Magnum (COM)' }] : []), ...(own.length ? [{ code: 'ALL', name: 'All clients' }] : []), ...own]
  const comMode = client === 'MAGNUM' || client === 'ALL'
  const COM_WH = [...WAREHOUSES, 'UAT']
  const [client, setClient] = useState(() => localStorage.getItem('cc_bay_client') || '')
  const [wh, setWh] = useState(() => localStorage.getItem('cc_bay_wh') || '')
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState(null)
  const [moved, setMoved] = useState(new Set())
  const [tick, setTick] = useState(0)
  const [stamp, setStamp] = useState(null)
  const last = useRef({})
  const [tape, setTapeW] = useTape()

  useEffect(() => { if (!client && clients.length) setClient(clients[0].code) }, [clients.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { client && localStorage.setItem('cc_bay_client', client) }, [client])
  useEffect(() => { wh && localStorage.setItem('cc_bay_wh', wh) }, [wh])

  useEffect(() => {
    if (!client) return
    let live = true
    const comWh = COM_WH.includes(wh) ? wh : 'JHB'
    Promise.all([
      client === 'MAGNUM' ? Promise.resolve({ data: [] }) : supabase.rpc('coolerco_register_bay_board', { p_client: client === 'ALL' ? null : client, p_warehouse: null }),
      comMode && (client === 'MAGNUM' || COM_WH.includes(wh)) ? supabase.rpc('coolerco_com_bay_board', { p_warehouse: comWh }) : Promise.resolve({ data: [] }),
    ]).then(([a, b]) => {
      if (!live) return
      const error = a.error || b.error
      if (error) { setErr(/coolerco_register_bay_board/.test(error.message) ? 'The bay board needs database script 066.' : /coolerco_com_bay_board/.test(error.message) ? 'Magnum coolers on the bay board need database script 084.' : error.message); return }
      const data = [...(a.data || []), ...(b.data || [])]
      setErr(null)
      const prev = last.current, now = {}, changed = new Set()
      for (const r of data || []) { const k = `${r.bay}|${r.status}|${r.location_code}`; now[r.asset_number] = k; if (prev[r.asset_number] && prev[r.asset_number] !== k) changed.add(r.asset_number) }
      last.current = now
      setMoved(changed); setRows(data || []); setStamp(new Date())
      if (!wh) { const w = client === 'MAGNUM' ? 'JHB' : (data || []).find(r => r.warehouse_code)?.warehouse_code; if (w) setWh(w) }
    })
    return () => { live = false }
  }, [client, tick, comMode ? wh : '']) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setTick(x => x + 1) }, comMode ? REFRESH * 4 : REFRESH) // COM boards are big: every minute
    return () => clearInterval(t)
  }, [comMode])

  const whs = useMemo(() => {
    const own = [...new Set((rows || []).filter(r => r.client_code !== 'MAGNUM').map(r => r.warehouse_code).filter(Boolean))]
    return client === 'MAGNUM' ? COM_WH : client === 'ALL' ? [...new Set([...COM_WH, ...own])] : own.sort()
  }, [rows, client]) // eslint-disable-line react-hooks/exhaustive-deps
  const [find, setFind] = useState('')
  const whRows = useMemo(() => (rows || []).filter(r => !wh || r.warehouse_code === wh), [rows, wh])
  // Quick filter (Wanda 7 Dec): model, condition, branding, status. Pick a status and see which bays its coolers sit in;
  // pick a model to see where all of that model are. Counts on each chip follow the other filters.
  const [filt, setFilt] = useState({})
  const fq = find.trim().toUpperCase()
  const here = useMemo(() => whRows.filter(r => FILTERS.every(f => !filt[f.key] || (r[f.key] || '—') === filt[f.key])
    && (!fq || [r.asset_number, r.bar_code, r.local_code, r.serial_number].some(v => (v || '').toUpperCase().includes(fq)))), [whRows, filt, fq])
  const optsFor = key => {
    const m = {}
    for (const r of whRows) if (FILTERS.every(f => f.key === key || !filt[f.key] || (r[f.key] || '—') === filt[f.key])) { const v = r[key] || '—'; m[v] = (m[v] || 0) + 1 }
    return Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }
  const nFilt = Object.values(filt).filter(Boolean).length
  const byBay = useMemo(() => Object.fromEntries(BAYS.map(b => [b.key, here.filter(r => r.bay === b.key)])), [here])
  const stores = useMemo(() => {
    const m = {}
    for (const r of here.filter(r => r.bay === 'store')) (m[r.location_code] ||= { code: r.location_code, name: r.location_name, list: [] }).list.push(r)
    return Object.values(m).sort((a, b) => a.code.localeCompare(b.code))
  }, [here])
  const inWh = here.filter(r => r.bay !== 'store')

  return (
    <>
      <Topbar title="Bay board" sub="Where every cooler is right now · Demo / Tiger and other clients CoolerCo runs" actions={
        <button className="btn btn-ghost btn-sm" onClick={() => setTick(t => t + 1)}>↻ Refresh</button>} />
      <div className="page-content">
        {err && <div className="form-msg error">{err}</div>}
        <div className="filters" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select className="field-ctrl" style={{ width: 'auto' }} value={client} onChange={e => { setClient(e.target.value); last.current = {} }} aria-label="Client">
            {clients.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          <select className="field-ctrl" style={{ width: 'auto' }} value={wh} onChange={e => setWh(e.target.value)} aria-label="Warehouse">
            {whs.map(w => <option key={w} value={w}>{w === 'UAT' ? 'COM UAT test coolers' : WH_NAMES[w] ? `${WH_NAMES[w]} · ${w}` : w}</option>)}
          </select>
          <span className="text3" style={{ fontSize: 11 }}>{stamp ? `Live · updated ${stamp.toLocaleTimeString('en-ZA')}` : 'Loading…'} · {num(inWh.length)} in the warehouse · {num(here.length - inWh.length)} at stores</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <TapePicker tape={tape} onChange={setTapeW} />
            <button className="btn btn-ghost btn-sm" disabled={!here.length} onClick={() => scanSheet(whRows, client, wh, stores)} title="A4 'warehouse floor' with a QR per cooler — print it or show it on a screen and scan it">🖨 Scan sheet</button>
            {!isIphone() && <button className="btn btn-ghost btn-sm" disabled={!inWh.length} onClick={() => printLabelDirect(inWh.map(asLabel), tape)} title="Barcode labels (P-touch) for every cooler in the warehouse">🏷 Barcodes ({num(inWh.length)})</button>}
            {!isIphone() && <button className="btn btn-ghost btn-sm" disabled={!stores.length} onClick={() => printCoolerStickers(client, here.filter(r => r.bay === 'store').map(r => ({ asset: r.asset_number, barcode: r.asset_number, model: r.model })), { tape }).catch(e => alert(e.message))} title="Cooler stickers (store QR) for every cooler at a store">🧊 Stickers</button>}
          </span>
        </div>

        <details className="sec" open style={{ marginTop: 8 }}>
          <summary>🔎 Quick filter{nFilt ? ` · ${nFilt} on · ${num(here.length)} of ${num(whRows.length)} coolers` : ' · model, condition, branding, status'}</summary>
          <div className="sec-body">
            {FILTERS.map(f => { const opts = optsFor(f.key); return (
              <div key={f.key} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 6 }}>
                <span className="text3" style={{ fontSize: 11, minWidth: 70, paddingTop: 3 }}>{f.icon} {f.label}</span>
                <div className="chip-pick">
                  <button className={`chip-opt${!filt[f.key] ? ' on' : ''}`} onClick={() => setFilt(x => ({ ...x, [f.key]: '' }))}>All</button>
                  {opts.map(([v, n]) => <button key={v} className={`chip-opt${filt[f.key] === v ? ' on' : ''}`} title={v} onClick={() => setFilt(x => ({ ...x, [f.key]: x[f.key] === v ? '' : v }))}>{v.length > 34 ? v.slice(0, 32) + '…' : v} <b>{n}</b></button>)}
                </div>
              </div>) })}
            {nFilt > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setFilt({})}>✕ Clear filters</button>}
            <div className="text3" style={{ fontSize: 10.5, marginTop: 4 }}>Tip: pick a status (e.g. "awaiting repair") — every cooler with it should sit in one bay. A cooler in another bay, or a model / condition where you don't expect it, needs a look.</div>
          </div>
        </details>

        {client === 'MAGNUM'
          ? <div className="card" style={{ margin: '10px 0' }}><div style={{ padding: 10, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input className="field-ctrl" style={{ flex: 1, minWidth: 200 }} value={find} onChange={e => setFind(e.target.value)} placeholder="🔎 Find a cooler on the board: barcode, SAP no or AST" />
              <Link to="/scan" className="btn btn-primary btn-sm" title="Scan a Magnum cooler into a bay - goes to COM as an Asset Touch">📷 Bay scan (COM)</Link>
              <span className="text3" style={{ fontSize: 10.5, flexBasis: '100%' }}>Magnum coolers: COM is the master. The bay comes from the COM status (updated with each COM download, 4× a day); 📦 picked, 🚚 on the truck, coming back and ⏳ steps not yet in COM come from CoolerCo straight away.</span>
            </div></div>
          : <>
              <ScanBox wh={wh} onDone={() => setTick(t => t + 1)} />
              {client === 'ALL' && <input className="field-ctrl" style={{ width: '100%', marginBottom: 8 }} value={find} onChange={e => setFind(e.target.value)} placeholder="🔎 Find a cooler on the board: barcode, SAP no or AST" />}
            </>}

        <div className="bay-grid">
          {BAYS.filter(b => byBay[b.key]?.length || !['branding', 'scrap'].includes(b.key)).map(b => (
            <div key={b.key} className={`bay-col bay-${b.key}`}>
              <div className="bay-head"><span>{b.icon} {b.label}</span><b>{byBay[b.key].length}</b></div>
              <div className="bay-hint">{b.hint}</div>
              {byBay[b.key].slice(0, MAX_TILES).map(r => <Tile key={r.client_code + r.asset_number} r={r} moved={moved.has(r.asset_number)} all={client === 'ALL'} />)}
              {byBay[b.key].length > MAX_TILES && <div className="bay-empty" style={{ fontSize: 11 }}>+ {num(byBay[b.key].length - MAX_TILES)} more — use 🔎 Find or the quick filter</div>}
              {!byBay[b.key].length && <div className="bay-empty">—</div>}
            </div>))}
        </div>

        <details className="sec" style={{ marginTop: 10 }}>
          <summary>🏪 At stores ({num(here.length - inWh.length)} coolers · {num(stores.length)} stores)</summary>
          <div className="sec-body bay-stores">
            {stores.map(s => (
              <div key={s.code} className="bay-store"><div><b>{s.name || s.code}</b> <span className="mono text3">{s.code}</span></div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>{s.list.map(r => <Tile key={r.asset_number} r={r} moved={moved.has(r.asset_number)} small />)}</div></div>))}
          </div>
        </details>
      </div>
    </>
  )
}

const asLabel = r => ({ name: r.asset_number, bar_code: r.asset_number, local_code: r.serial_number, product_variant: r.model, warehouse: r.warehouse_code })

function Tile({ r, moved, small, all }) {
  const com = r.client_code === 'MAGNUM'
  return (
    <div className={`bay-tile${moved ? ' moved' : ''}${small ? ' small' : ''}`} title={`${r.status}${r.com_status && r.com_status !== r.status ? ' · COM: ' + r.com_status : ''}${r.open_case ? ' · ' + r.open_case : ''}`}>
      <div className="mono"><b>{com ? (r.bar_code || r.asset_number) : r.asset_number}</b>{all && <span className="tag tag-neutral" style={{ marginLeft: 4 }}>{com ? 'Magnum' : r.client_code}</span>}{r.has_label === false && !com && <span className="tag tag-orange" style={{ marginLeft: 4 }}>🏷 no barcode</span>}</div>
      {com && !small && <div className="text3 trunc mono" style={{ fontSize: 10.5 }}>SAP {r.local_code || '—'} · {r.asset_number.slice(-8)}</div>}
      {com && r.pending && <div className="tag tag-orange trunc">⏳ COM: {r.pending}</div>}
      {!small && <div className="text3 trunc">{r.model}</div>}
      {!small && <div className="text3 trunc">{r.status}</div>}
      {r.picked_for && <div className="tag tag-blue">📦 {r.picked_for}</div>}
      {!r.picked_for && r.open_case && !small && <div className="tag tag-neutral trunc">{r.open_case_type?.replace(/ of Asset| an Asset/, '')} · {r.open_case.slice(-6)}</div>}
    </div>
  )
}

function ScanBox({ wh, onDone }) {
  const [mode, setMode] = useState('receive')
  const [code, setCode] = useState('')
  const [cam, setCam] = useState(false)
  const [res, setRes] = useState(null)
  const [busy, setBusy] = useState(false)
  async function go(raw, confirm = false) {
    const c = (confirm ? raw : (codeCandidates(raw)[0] || raw || '')).trim(); if (!c) return
    setBusy(true); setCode('')
    const { data, error } = mode === 'receive'
      ? await supabase.rpc('coolerco_register_receive', confirm ? { p_code: c, p_warehouse: wh || null, p_confirm: true } : { p_code: c, p_warehouse: wh || null })
      : await supabase.rpc('coolerco_register_check', { p_code: c })
    setBusy(false)
    const bad = error || data?.ok === false || data?.found === false || (mode === 'check' && data?.free === false)
    navigator.vibrate?.(bad ? [80, 60, 80] : 40)
    setRes({ c, mode, error: error?.message, d: data, bad }); onDone()
  }
  const d = res?.d || {}
  const bay = BAYS.find(b => b.key === d.bay)
  return (
    <div className="card" style={{ margin: '10px 0' }}>
      <div style={{ padding: 10 }}>
        <div className="filters" style={{ gap: 6, alignItems: 'center' }}>
          <div className="seg">
            <button type="button" className={`seg-btn${mode === 'receive' ? ' on' : ''}`} onClick={() => setMode('receive')}>📥 Receive</button>
            <button type="button" className={`seg-btn${mode === 'check' ? ' on' : ''}`} onClick={() => setMode('check')}>🔎 Check</button>
          </div>
          <form style={{ display: 'flex', gap: 6, flex: 1, minWidth: 200 }} onSubmit={e => { e.preventDefault(); go(code) }}>
            <input className="field-ctrl" style={{ flex: 1 }} value={code} onChange={e => setCode(e.target.value)} aria-label="Cooler"
              placeholder={mode === 'receive' ? 'Scan a cooler arriving at the warehouse' : 'Scan a cooler: where is it, is it free?'} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCam(true)}>📷</button>
            <button className="btn btn-primary btn-sm" disabled={busy || !code.trim()}>{busy ? '…' : 'Go'}</button>
          </form>
        </div>
        {res && (
          <div className={`form-msg ${res.bad ? 'error' : 'success'}`} style={{ marginTop: 8 }}>
            {res.error ? (/register_(receive|check)/.test(res.error) ? 'Needs database script 066.' : res.error)
              : d.reason === 'not_found' || d.found === false ? `⛔ “${res.c}” is not a cooler we know.`
              : d.reason === 'at_store' ? <>⚠️ <b>{d.asset_number}</b> — the register says it is at <b>{d.store}</b> and no case is bringing it back. Check the cooler, then{' '}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => go(d.asset_number, true)}>📥 Receive anyway</button></>
              : res.mode === 'receive' ? <>📥 <b>{d.asset_number}</b> — {d.message}{bay ? <> · {bay.icon} {bay.label}</> : null}</>
              : <>🔎 <b>{d.asset_number}</b> · {bay ? `${bay.icon} ${bay.label}` : d.bay} · {d.status}{d.open_case ? ` · case ${d.open_case}` : ''} — {d.free ? '✅ free to pick for a case' : `⛔ not available: ${d.why}`}</>}
          </div>)}
      </div>
      {cam && <CameraScan onClose={() => setCam(false)} onResult={t => { setCam(false); go(t) }} />}
    </div>
  )
}

// 🖨 A4 scan sheet: page 1 = the warehouse floor (bays) with a QR per cooler; page 2 = the stores with each cooler's
// barcode QR and (script 065) its cooler sticker QR. Opens the print window (print, or save as PDF / show on a screen).
async function scanSheet(rows, client, wh, stores) {
  const w = window.open('', '_blank', 'width=1100,height=800')
  if (!w) return alert('Allow pop-ups for CoolerCo-Ops to print the scan sheet.')
  w.document.write('<p style="font-family:sans-serif">Making the scan sheet…</p>')
  const QR = await import('qrcode')
  const qr = t => QR.toDataURL(String(t), { margin: 0, width: 220, errorCorrectionLevel: 'M' })
  const inWh = rows.filter(r => r.bay !== 'store')
  let tok = {}
  const atStores = rows.filter(r => r.bay === 'store')
  if (atStores.length) {
    const { data } = await supabase.rpc('coolerco_cooler_tags_for', { p_client: client, p_assets: atStores.map(r => r.asset_number), p_printed: false })
    tok = Object.fromEntries((data || []).map(t => [t.asset, t.token]))
  }
  const tile = async r => `<div class="t"><img src="${await qr(r.asset_number)}"><div><b>${esc(r.asset_number)}</b><br><small>${esc(r.model || '')}</small><br><small class="s">${esc(r.status)}</small>${r.has_label === false ? '<br><small class="w">no barcode yet</small>' : ''}</div></div>`
  const bays = (await Promise.all(BAYS.filter(b => b.key !== 'store').map(async b => {
    const list = inWh.filter(r => r.bay === b.key)
    if (!list.length && ['branding', 'scrap', 'truck'].includes(b.key)) return ''
    return `<section class="bay"><h3>${b.icon} ${esc(b.label)} <span>${list.length}</span></h3><div class="tiles">${(await Promise.all(list.map(tile))).join('') || '<i>empty</i>'}</div></section>`
  }))).join('')
  const storeBlocks = (await Promise.all(stores.map(async s => `<section class="store"><h4>🏪 ${esc(s.name || s.code)} <small>${esc(s.code)}</small></h4>${(await Promise.all(s.list.map(async r =>
    `<div class="t2"><div class="pair"><img src="${await qr(r.asset_number)}"><small>barcode</small></div>${tok[r.asset_number] ? `<div class="pair"><img src="${await qr(`${location.origin}/k/${tok[r.asset_number]}`)}"><small>store sticker</small></div>` : ''}<div><b>${esc(r.asset_number)}</b><br><small>${esc(r.model || '')}</small></div></div>`))).join('')}</section>`))).join('')
  w.document.open()
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Scan sheet ${esc(client)} ${esc(wh)}</title><style>
    @page { size: A4 landscape; margin: 8mm } body { font: 10px system-ui, Arial, sans-serif; color: #0f172a; margin: 0 }
    h1 { font-size: 15px; margin: 0 0 2px } .sub { color: #475569; margin-bottom: 6px }
    .floor { display: grid; grid-template-columns: repeat(auto-fill, minmax(62mm, 1fr)); gap: 3mm }
    .bay { border: 2px solid #94a3b8; border-radius: 3mm; padding: 2mm; break-inside: avoid } .bay h3 { margin: 0 0 2mm; font-size: 12px; display: flex; justify-content: space-between }
    .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 2mm } .t { display: flex; gap: 2mm; align-items: center; border: 1px dashed #cbd5e1; padding: 1.5mm; break-inside: avoid }
    .t img { width: 18mm; height: 18mm } .s { color: #475569 } .w { color: #b45309; font-weight: 700 }
    .page2 { break-before: page } .stores { display: grid; grid-template-columns: repeat(auto-fill, minmax(88mm, 1fr)); gap: 3mm }
    .store { border: 2px solid #94a3b8; border-radius: 3mm; padding: 2mm; break-inside: avoid } .store h4 { margin: 0 0 2mm; font-size: 11px }
    .t2 { display: flex; gap: 2mm; align-items: center; margin-bottom: 1.5mm } .pair { text-align: center } .pair img { width: 17mm; height: 17mm; display: block } .pair small { font-size: 7px; color: #475569 }
  </style></head><body>
    <h1>🏭 ${esc(client)} · ${esc(wh || '')} — warehouse floor (scan sheet)</h1><div class="sub">Demo sheet: each QR = one cooler's barcode. Printed ${new Date().toLocaleString('en-ZA')}. Reprint after moves to see the new bays.</div>
    <div class="floor">${bays}</div>
    ${storeBlocks ? `<div class="page2"><h1>🏪 Coolers at stores</h1><div class="sub">Left QR = barcode (driver / rep scan) · right QR = store sticker (customer: opens the store's portal with the cooler chosen).</div><div class="stores">${storeBlocks}</div></div>` : ''}
    <script>window.onload = () => setTimeout(() => window.print(), 400)<\/script></body></html>`)
  w.document.close()
}
