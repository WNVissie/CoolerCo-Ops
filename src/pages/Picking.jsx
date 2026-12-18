import { useState, useEffect, useMemo, useRef } from 'react'
import Topbar from '../components/Topbar'
import { useClientScope } from '../components/ClientScope'
import Drawer from '../components/Drawer'
import CameraScan from '../components/CameraScan'
import LabelPrompt, { labelAfterScan } from '../components/LabelPrompt'
import PickingLegacy from './PickingLegacy'
import ClientPicking from './ClientPicking'
import RouteLoadCount from './RouteLoadCount'
import { flowLabel } from './ScanFlow'
import { useAccess } from '../lib/access'
import { supabase } from '../lib/supabase'
import { num, WAREHOUSES, WH_NAMES, whCaseName, condColor, CASE_TYPE_ICON } from '../lib/helpers'
import { entryTimer, printLabel, printLabelDirect, isIphone } from '../lib/labels'

// 📦 Picking (script 024). Same routing prep as the routing app, but CoolerCo helps:
//  ✨ suggests the best RTW cooler per stop (family → requested condition → brand → model), fills a whole day in one tap
//  📷 scan to pick: the scan finds its own stop; wrong cooler / not RTW / other warehouse / reserved = buzz + red card
//  🆕 new stock protection: A - New for a used request needs a reason · every step is logged (coolerco_asset_movements)
// Writes go to routing prep only where pick_writes_routing is on (TEST/UAT). Elsewhere: read-only. No 024 → old board.
const pad = n => String(n).padStart(2, '0')
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` // phone's local date
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d) }
const today = () => ymd(new Date())
const dayLabel = d => new Date(d + 'T12:00:00').toLocaleDateString('en-ZA', { weekday: 'short', day: '2-digit', month: 'short' })
const keep = (k, d) => { try { return localStorage.getItem(k) ?? d } catch { return d } }
const put = (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }
const buzz = bad => { try { navigator.vibrate?.(bad ? [120, 80, 120, 80, 200] : 60) } catch { /* no vibrate */ } }
const beep = bad => {
  try {
    const A = window.AudioContext || window.webkitAudioContext; const ctx = new A(); const o = ctx.createOscillator(); const g = ctx.createGain()
    o.frequency.value = bad ? 220 : 880; o.type = bad ? 'square' : 'sine'; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination)
    o.start(); o.stop(ctx.currentTime + (bad ? 0.45 : 0.12)); o.onended = () => ctx.close()
  } catch { /* no audio */ }
}

const FLAG = {
  no_selection: ['❗', 'No cooler selected', 'red'],
  not_rtw: ['🟠', 'Not Ready to Work', 'orange'],
  at_pos: ['🏪', 'Cooler is at a store', 'red'],
  other_wh: ['🏢', 'Other warehouse', 'red'],
  family: ['🧩', 'Other family than asked', 'red'],
  upgrade_new: ['🆕', 'A - New for a used request', 'purple'],
  condition: ['🔶', 'Other condition than asked', 'orange'],
  brand: ['🏷', 'Other branding than asked', 'orange'],
  double_booked: ['⛔', 'Also selected for another case', 'red'],
  reserved_elsewhere: ['⛔', 'Reserved for another case', 'red'],
  not_picked: ['⏳', 'Not picked yet', 'orange'],
}
FLAG.supervisor_override = ['🧑‍✈️', 'Supervisor override', 'purple']
const PROBLEM_FLAGS = ['not_rtw', 'at_pos', 'other_wh', 'family', 'condition', 'brand', 'double_booked']
const REASONS = ['No used stock of this model', 'Customer / Magnum asked for it', 'Approved by supervisor', 'Other cooler damaged']
const Flag = ({ f }) => { const [i, l, c] = FLAG[f] || ['•', f, 'neutral']; return <span className={`tag tag-${c}`} title={l}>{i} {l}</span> }

// 🟦 Magnum (COM stock, RouteIQ preparation) or 🟩 one button per self-managed client (CoolerCo register, script 057).
// Users blocked from Magnum (Demo / Tiger) only get the 🟩 board.
export default function Picking({ field = false }) {
  // field = inside the CoolerCo Field app (phone): no staff top bar, the Field header has Back + title
  const access = useAccess()
  const scope = useClientScope()
  // one button per client, each picking from that client's own stock (Wanda 25 Nov: name each client, not "Other clients")
  const others = (scope.clients || []).filter(c => c.code !== 'MAGNUM')
  const [mode, setMode] = useState(() => keep('cc_pick_mode', 'magnum'))
  const picked = mode !== 'magnum' && others.some(c => c.code === mode) ? mode : null
  const client = !access.magnum ? (picked || others[0]?.code || '') : picked
  useEffect(() => { put('cc_pick_mode', mode) }, [mode])
  const switcher = (access.magnum || others.length > 1) && (
    <div className="seg" role="group" aria-label="Whose stock" style={{ marginBottom: 10 }}>
      {access.magnum && <button className={`seg-btn${!client ? ' on' : ''}`} onClick={() => setMode('magnum')}>🟦 Magnum (COM)</button>}
      {others.map(c => <button key={c.code} className={`seg-btn${client === c.code ? ' on' : ''}`} onClick={() => setMode(c.code)}>🟩 {c.name}</button>)}
    </div>)
  if (!scope.ready || !access.ready) return <div className="load-state"><span className="spinner" /> Loading…</div>
  if (client) return <ClientPickingPage field={field} switcher={switcher} client={client} clientName={others.find(c => c.code === client)?.name} />
  if (!access.magnum) return null
  return <MagnumPicking field={field} switcher={switcher} onOther={code => setMode(code || others[0]?.code || 'magnum')} />
}

function ClientPickingPage({ field, switcher, client, clientName }) {
  const [wh, setWh] = useState(() => keep('cc_pick_wh', keep('cc_scan_wh', 'JHB')))
  const [day, setDay] = useState(today)
  useEffect(() => { put('cc_pick_wh', wh) }, [wh])
  const dayNav = <>
    <div className="seg">
      <button className="seg-btn" onClick={() => setDay(d => addDays(d, -1))} aria-label="Previous day">‹</button>
      {[[today(), 'Today'], [addDays(today(), 1), 'Tomorrow']].map(([d, l]) => <button key={d} className={`seg-btn${day === d ? ' on' : ''}`} onClick={() => setDay(d)}>{l}</button>)}
      <button className="seg-btn" onClick={() => setDay(d => addDays(d, 1))} aria-label="Next day">›</button>
    </div>
    <input type="date" className="field-ctrl" style={{ width: 'auto' }} value={day} onChange={e => e.target.value && setDay(e.target.value)} aria-label="Route date" />
    <span className="text3" style={{ fontSize: 11 }}>{dayLabel(day)}</span>
  </>
  return (
    <>
      {!field && <Topbar title="Picking" sub={`${clientName || 'Client'} · coolers from CoolerCo's own stock register`} />}
      <div className={field ? 'f-pad' : 'page-content'}>{switcher}<ClientPicking wh={wh} setWh={setWh} day={day} dayNav={dayNav} client={client} /></div>
    </>
  )
}

// CoolerCo's own case numbers look like CAS-yymmdd-… (COM's: CAS-1234567-…). Only those of a self-managed client
// (Demo, Tiger …) use CoolerCo stock — a Magnum request logged in CoolerCo still picks from COM stock, so the client is looked up.
const looksCoolerCo = n => /^CAS-\d{6}-/.test(n || '')

function MagnumPicking({ field, switcher, onOther }) {
  const [wh, setWh] = useState(() => keep('cc_pick_wh', keep('cc_scan_wh', 'JHB')))
  const [day, setDay] = useState(today)
  const [data, setData] = useState(null) // { writes, lines }
  const [legacy, setLegacy] = useState(false)
  const [err, setErr] = useState(null)
  const [show, setShow] = useState('all') // all | no_selection | problems | upgrade_new | to_pick
  const [tick, setTick] = useState(0)
  const [choose, setChoose] = useState(null) // line → candidates drawer
  // Routes open / closed (Wanda 7 Dec): remembered on this device
  const [closed, setClosed] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem('cc_pick_closed') || '[]')) } catch { return new Set() } })
  const saveClosed = n => { setClosed(n); try { localStorage.setItem('cc_pick_closed', JSON.stringify([...n].slice(-200))) } catch { /* private mode */ } }
  const [scanOpen, setScanOpen] = useState(false)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { put('cc_pick_wh', wh) }, [wh])
  useEffect(() => {
    let live = true
    setErr(null)
    supabase.rpc('coolerco_pick_board', { p_from: day, p_to: day, p_warehouse: whCaseName(wh) }).then(({ data: d, error }) => {
      if (!live) return
      if (error) { if (/does not exist|Could not find/i.test(error.message)) setLegacy(true); else setErr(error.message); return }
      setData(d)
    })
    return () => { live = false }
  }, [wh, day, tick])
  useEffect(() => { setData(null) }, [wh, day])
  // 🔁 088: scan flow level per case ({} without 088 = today's pick, load and store everywhere)
  const [flowOf, setFlowOf] = useState({})
  useEffect(() => {
    const ids = [...new Set((data?.lines || []).map(l => l.route_id).filter(Boolean))]
    if (!ids.length) return setFlowOf({})
    supabase.rpc('coolerco_scan_flow_for_routes', { p_routes: ids })
      .then(({ data: d, error }) => setFlowOf(error || !Array.isArray(d) ? {} : Object.fromEntries(d.map(x => [x.case_number, x.level]))))
  }, [data])
  const [clientOf, setClientOf] = useState({}) // case number → client code, for CoolerCo-numbered stops
  useEffect(() => {
    const nums = [...new Set((data?.lines || []).map(l => l.case_number).filter(looksCoolerCo))]
    if (!nums.length) return setClientOf({})
    supabase.from('coolerco_cases').select('case_number,client_code').in('case_number', nums)
      .then(({ data: d }) => setClientOf(Object.fromEntries((d || []).map(x => [x.case_number, x.client_code]))))
  }, [data])
  // 🏷 every cooler leaves with a barcode (Wanda 30 Nov): label status of the coolers chosen for a stop (script 023)
  const [labelOf, setLabelOf] = useState({})
  useEffect(() => {
    const ids = [...new Set((data?.lines || []).map(l => l.selected_asset).filter(Boolean))]
    if (!ids.length) return setLabelOf({})
    supabase.from('coolerco_asset_labels').select('asset,status').in('asset', ids)
      .then(({ data: d, error }) => { if (!error) setLabelOf(Object.fromEntries((d || []).map(x => [x.asset, x.status]))) })
  }, [data])
  const needsLabel = l => l.selected_asset && (['needed', 'printed'].includes(labelOf[l.selected_asset])
    || (l.selected_bar_code && !String(l.selected_bar_code).startsWith('11') && labelOf[l.selected_asset] !== 'confirmed'))
  async function printFor(l) {
    const a = { name: l.selected_asset, bar_code: l.selected_bar_code, local_code: l.selected_local_code, product_variant: l.selected_variant || l.selected_base, warehouse: WH_NAMES[wh] }
    const how = isIphone() ? await printLabel(a) : await printLabelDirect(a)
    if (how === 'cancelled') return
    await supabase.rpc('coolerco_label_mark', { p_assets: [l.selected_asset], p_action: 'printed', p_reason: labelOf[l.selected_asset] ? null : 'never_labelled' }).then(() => {}, () => {})
    setLabelOf(m => ({ ...m, [l.selected_asset]: 'printed' }))
    setMsg({ t: `🏷 ${l.selected_bar_code} sent to print — stick it on, then scan it to pick (that confirms the label).` })
  }
  const nameOf = useClientScope().clients?.reduce((m, c) => ({ ...m, [c.code]: c.name }), {}) || {}
  const isClientCase = n => looksCoolerCo(n) && !!clientOf[n] && clientOf[n] !== 'MAGNUM'

  // The routing app's routes can carry Demo / Tiger stops too (one driver, one truck). Their coolers come from CoolerCo's own
  // stock, so they are picked on the 🟩 board — the Magnum board shows only the COM stops; a route with only client stops is left out.
  const lines = useMemo(() => (data?.lines || []).filter(l => !isClientCase(l.case_number)), [data, clientOf]) // eslint-disable-line react-hooks/exhaustive-deps
  const clientStops = useMemo(() => (data?.lines || []).filter(l => isClientCase(l.case_number)), [data, clientOf]) // eslint-disable-line react-hooks/exhaustive-deps
  const writes = !!data?.writes
  const count = f => lines.filter(l => (l.flags || []).includes(f)).length
  const problems = lines.filter(l => (l.flags || []).some(f => PROBLEM_FLAGS.includes(f))).length
  const picked = lines.filter(l => l.picked).length
  const shown = useMemo(() => lines.filter(l => show === 'all'
    || (show === 'problems' ? (l.flags || []).some(f => PROBLEM_FLAGS.includes(f)) : show === 'to_pick' ? l.selected_asset && !l.picked : (l.flags || []).includes(show))), [lines, show])
  const routes = useMemo(() => {
    const m = new Map()
    shown.forEach(l => { if (!m.has(l.route_id)) m.set(l.route_id, { r: l, lines: [] }); m.get(l.route_id).lines.push(l) })
    return [...m.values()]
  }, [shown])

  async function autofill() {
    if (!confirm(`Fill every stop without a cooler on ${dayLabel(day)} (${WH_NAMES[wh]}) with its best match?\nOnly exact condition matches are filled; the rest stay for you to choose.`)) return
    setBusy(true)
    const { data: r, error } = await supabase.rpc('coolerco_pick_autofill', { p_date: day, p_warehouse: whCaseName(wh) })
    setBusy(false)
    if (error || r?.error) setMsg({ bad: true, t: error?.message || r.error })
    else setMsg({ t: `✨ ${r.filled} stop(s) filled.${r.left ? ` ${r.left} still need you (no exact match — tap ✨ Choose).` : ''}` })
    setTick(t => t + 1)
  }
  async function undo(l, what) {
    const reason = prompt(what === 'pick' ? `Undo the pick of ${l.selected_bar_code}? Reason:` : `Remove ${l.selected_bar_code} from this stop? Reason:`)
    if (!reason?.trim()) return
    const { data: r, error } = await supabase.rpc('coolerco_pick_undo', { p_route: l.route_id, p_case: l.case_number, p_what: what, p_reason: reason })
    if (error || r?.error) setMsg({ bad: true, t: error?.message || r.error }); else setTick(t => t + 1)
  }

  if (legacy) return <PickingLegacy />
  const card = (key, label, value, sub, color) => (
    <button type="button" className={`stat-card c-${color}`} aria-pressed={show === key} onClick={() => setShow(show === key ? 'all' : key)}
      style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', outline: show === key ? '2px solid var(--accent)' : 'none' }}>
      <div className="stat-label">{label}</div><div className="stat-value">{data ? num(value) : '…'}</div><div className="stat-sub">{sub}</div>
    </button>)

  return (
    <>
      {!field && <Topbar title="Picking" sub="Suggested cooler per stop → scan to pick · wrong coolers are stopped"
        actions={writes && <button className="btn btn-primary btn-sm" onClick={() => setScanOpen(o => !o)}>📷 Scan to pick</button>} />}
      <div className={field ? 'f-pad' : 'page-content'}>
        {switcher}
        {field && writes && <button className="btn btn-primary f-scan-big" onClick={() => setScanOpen(o => !o)}>📷 Scan a cooler to pick</button>}
        <div className="filters" style={{ flexWrap: 'wrap', gap: 8 }}>
          <select className="field-ctrl" style={{ width: 'auto' }} value={wh} onChange={e => setWh(e.target.value)} aria-label="Warehouse">
            {WAREHOUSES.map(w => <option key={w} value={w}>🏢 {WH_NAMES[w]}</option>)}
          </select>
          <div className="seg">
            <button className="seg-btn" onClick={() => setDay(d => addDays(d, -1))} aria-label="Previous day">‹</button>
            {[[today(), 'Today'], [addDays(today(), 1), 'Tomorrow']].map(([d, l]) => <button key={d} className={`seg-btn${day === d ? ' on' : ''}`} onClick={() => setDay(d)}>{l}</button>)}
            <button className="seg-btn" onClick={() => setDay(d => addDays(d, 1))} aria-label="Next day">›</button>
          </div>
          <input type="date" className="field-ctrl" style={{ width: 'auto' }} value={day} onChange={e => e.target.value && setDay(e.target.value)} aria-label="Route date" />
          <span className="text3" style={{ fontSize: 11 }}>{dayLabel(day)}</span>
          {writes && <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} disabled={busy || !count('no_selection')} onClick={autofill}>✨ Fill suggestions ({count('no_selection')})</button>}
        </div>
        {data && !writes && <div className="notice warn">👁 Read-only on this database — selecting and picking are done in the routing app here. (CoolerCo picking is switched on for UAT/TEST.)</div>}
        {err && <div className="form-msg error">{err}</div>}
        {msg && <div className={`form-msg ${msg.bad ? 'error' : 'success'}`}>{msg.t}</div>}

        {writes && (data?.overrides || []).length > 0 && (
          <div className="card" style={{ padding: 10, marginBottom: 10, borderColor: 'var(--orange)' }}>
            <div className="card-title" style={{ marginBottom: 6 }}>🙋 Waiting for a supervisor ({data.overrides.length})</div>
            {data.overrides.map(o => <OverrideRow key={o.id} o={o} lines={lines} canDecide={data.can_override} onDone={t => { setMsg(t); setTick(n => n + 1) }} />)}
          </div>)}
        {scanOpen && writes && <PickScan day={day} wh={wh} onPicked={() => setTick(t => t + 1)} onClose={() => setScanOpen(false)} />}

        <div className="stats-row">
          {card('all', '🚚 Stops to prepare', lines.length, `${new Set(lines.map(l => l.route_id)).size} route(s) · deliveries + replacements`, 'accent')}
          {card('no_selection', '❗ No cooler', count('no_selection'), 'tap ✨ Fill suggestions', count('no_selection') ? 'red' : 'green')}
          {card('to_pick', '✅ Picked', picked, `${lines.filter(l => l.selected_asset && !l.picked).length} selected, still to scan`, picked === lines.length && lines.length ? 'green' : 'orange')}
          {card('problems', '⚠ Problems', problems, 'not RTW, wrong family, at a store…', problems ? 'red' : 'green')}
          {card('upgrade_new', '🆕 New for used', count('upgrade_new'), 'A - New given where used was asked', count('upgrade_new') ? 'purple' : 'green')}
        </div>

        {clientStops.length > 0 && <div className="notice" style={{ marginBottom: 8 }}>🟩 {clientStops.length} stop{clientStops.length > 1 ? 's' : ''} on {[...new Set(clientStops.map(l => l.route_number))].join(', ')} — their coolers come from CoolerCo's own stock.
          {[...new Set(clientStops.map(l => clientOf[l.case_number]))].map(code => <button key={code} className="btn btn-primary btn-sm" style={{ marginLeft: 8 }} onClick={() => onOther(code)}>🟩 Pick on {nameOf[code] || code}</button>)}</div>}
        {!data && !err && <div className="load-state"><span className="spinner" /> Loading routes…</div>}
        {data && !lines.length && <div className="empty-state"><div className="empty-ico">📦</div><div>No delivery or replacement stops on {dayLabel(day)} for {WH_NAMES[wh]}.</div><div className="text3" style={{ fontSize: 11 }}>Routes are made in the routing app.</div></div>}
        {data && lines.length > 0 && !shown.length && <div className="empty-state"><div className="empty-ico">✅</div><div>Nothing in this filter.</div></div>}

        {routes.length > 1 && <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 6 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => saveClosed(new Set([...closed].filter(id => !routes.some(x => x.r.route_id === id))))}>⊕ Expand all</button>
          <button className="btn btn-ghost btn-sm" onClick={() => saveClosed(new Set([...closed, ...routes.map(x => x.r.route_id)]))}>⊖ Collapse all</button>
        </div>}
        {routes.map(({ r, lines: ls }) => {
          const p = ls.filter(l => l.picked).length, s = ls.filter(l => l.selected_asset).length
          return (
            <details key={r.route_id} className="card wh-card" style={{ marginBottom: 10 }} open={!closed.has(r.route_id)}
              onToggle={e => { const isOpen = e.currentTarget.open; if (isOpen === !closed.has(r.route_id)) return; const n = new Set(closed); isOpen ? n.delete(r.route_id) : n.add(r.route_id); saveClosed(n) }}>
              <summary className="wh-card-hd">
                <div style={{ minWidth: 0 }}>
                  <div className="card-title"><span className="text3" style={{ fontSize: 11, marginRight: 4 }}>{closed.has(r.route_id) ? '▸' : '▾'}</span>🚚 {r.route_number}{r.is_ncd ? <span className="tag tag-purple" style={{ marginLeft: 6 }}>NCD</span> : null}</div>
                  <div className="text3" style={{ fontSize: 10.5 }}>{r.driver || 'No driver yet'} · {r.route_status}</div>
                </div>
                <div className="prep-pills">
                  <span className={`tag tag-${s === ls.length ? 'green' : 'red'}`}>🎯 {s}/{ls.length} chosen</span>
                  <span className={`tag tag-${p === ls.length ? 'green' : 'orange'}`}>✅ {p}/{ls.length} picked</span>
                  {[...new Set(ls.map(l => flowOf[l.case_number]).filter(v => v && v !== 'pick_load_store'))].map(v => <span key={v} className="tag tag-purple">🔁 {flowLabel(v)}</span>)}
                </div>
              </summary>
              <div className="tbl-wrap">
                <table className="tbl pick-tbl">
                  <thead><tr><th>#</th><th>Stop</th><th>Asked for</th><th>Cooler</th><th>Status</th>{writes && <th></th>}</tr></thead>
                  <tbody>{ls.map(l => (
                    <tr key={l.case_number}>
                      <td className="text3">{l.stop_sequence ?? '—'}</td>
                      <td style={{ fontSize: 11 }}>
                        <div className="mono" style={{ fontSize: 10.5 }}>{CASE_TYPE_ICON[l.case_type] || '•'} {l.case_number}</div>
                        <div className="trunc text3" style={{ maxWidth: 200, fontSize: 10.5 }} title={l.point_of_sale}>{l.point_of_sale}</div>
                      </td>
                      <td style={{ fontSize: 11 }}>
                        <div>{l.req_family_name || l.req_base || '—'}</div>
                        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 2 }}>
                          {l.req_condition && <span className={`tag tag-${condColor(l.req_condition)}`}>{l.req_condition}</span>}
                          {l.req_brand && <span className="tag tag-neutral">{l.req_brand}</span>}
                        </div>
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {l.selected_asset ? <>
                          <div className="pick-codes">
                            <div><span className="text3">Barcode</span> <b className="mono">{l.selected_bar_code || '—'}</b></div>
                            <div><span className="text3">SAP no</span> <b className="mono">{l.selected_local_code || '—'}</b></div>
                            {l.selected_asset && l.selected_asset !== l.selected_bar_code && <div className="text3 mono" style={{ fontSize: 10 }}>{l.selected_asset}</div>}
                          </div>
                          <div className="text3 trunc" style={{ maxWidth: 190, fontSize: 10.5 }}>{l.selected_variant || l.selected_base}</div>
                          <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 2 }}>
                            {l.selected_condition && <span className={`tag tag-${condColor(l.selected_condition)}`}>{l.selected_condition}</span>}
                            {l.selected_brand && <span className="tag tag-neutral">{l.selected_brand}</span>}
                          </div>
                          {needsLabel(l) && (labelOf[l.selected_asset] === 'printed'
                            ? <div className="tag tag-blue" style={{ marginTop: 3 }}>🏷 printed · scan it to pick</div>
                            : <button className="btn btn-sm btn-primary" style={{ marginTop: 3 }} onClick={() => printFor(l)} title="This cooler has no readable barcode — it must leave with one">🏷 Print barcode first</button>)}
                        </> : <span className="text3">—</span>}
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {l.picked ? <span className="tag tag-green" title={l.picked_at ? new Date(l.picked_at).toLocaleString('en-ZA') : ''}>✅ Picked</span> : null}
                        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 3 }}>
                          {isClientCase(l.case_number) ? <span className="tag tag-green">🟩 CoolerCo stock (Demo / Tiger)</span>
                            : (l.flags || []).filter(f => f !== 'not_picked' || !l.picked).map(f => <Flag key={f} f={f} />)}
                        </div>
                        {l.reserved_for && <div className="text3" style={{ fontSize: 10 }}>also on {l.reserved_for}</div>}
                      </td>
                      {writes && <td style={{ whiteSpace: 'nowrap' }}>
                        {isClientCase(l.case_number)
                          ? <button className="btn btn-sm btn-primary" title="Demo / Tiger coolers come from CoolerCo's own stock — pick on that client's 🟩 board" onClick={() => onOther(clientOf[l.case_number])}>🟩 Pick on {nameOf[clientOf[l.case_number]] || clientOf[l.case_number]}</button>
                          : <button className={`btn btn-sm ${l.selected_asset ? 'btn-ghost' : 'btn-primary'}`} onClick={() => setChoose(l)}>✨ {l.selected_asset ? 'Change' : 'Choose'}</button>}
                        {l.selected_asset && <button className="btn btn-ghost btn-sm" title={l.picked ? 'Undo pick' : 'Remove cooler'} onClick={() => undo(l, l.picked ? 'pick' : 'select')}>↩</button>}
                      </td>}
                    </tr>))}
                  </tbody>
                </table>
              </div>
              {ls.some(l => flowOf[l.case_number] === 'store_only') && <RouteLoadCount routeId={r.route_id} />}
            </details>)
        })}
        <details className="sec" style={{ marginTop: 10 }}>
          <summary>ℹ️ How picking works here</summary>
          <div className="sec-body" style={{ fontSize: 11.5 }}>
            <p><b>1. Choose:</b> ✨ Fill suggestions gives every stop its best Ready-to-Work cooler: same family, the requested condition, then branding and model. It never offers a cooler reserved for another open case or on an open case. Stops without an exact match stay for you: ✨ Choose shows the options.</p>
            <p><b>2. Scan to pick:</b> scan the cooler — the app finds its stop by itself. ✅ green = picked. ⛔ red + buzz = wrong cooler, not RTW, other warehouse or already at a store; you can only go on with a reason.</p>
            <p><b>New stock:</b> giving <i>A - New</i> where <i>used</i> was asked needs a reason, so new stock is only used on purpose. Every choice, pick, swap and undo is logged with who and why.</p>
          </div>
        </details>
      </div>
      <Candidates line={choose} onClose={() => setChoose(null)} onChanged={() => setTick(n => n + 1)} onDone={t => { setChoose(null); setMsg({ t }); setTick(n => n + 1) }} />
    </>
  )
}

const CONDITIONS = ['A - New', 'B - Good as New', 'C - Used', 'D - Back of House only']
const COND_ERR = { writes_off: 'Read-only here.', bad_condition: 'Pick a condition.', reason_required: 'Give a reason.', blocked: 'Not allowed for this cooler.', not_allowed: 'Only a supervisor can approve.' }

// Mismatch helper (Wanda): 1) "Is COM's condition wrong?" → real condition goes to COM (COM Touch sync) and the pick goes on
// when it now fits; 2) supervisor (manager / system admin) gives a reason; 3) everyone else → 🙋 Ask supervisor (alert).
function Resolve({ res, kind, routeId, caseNo, how = 'screen', onRetry, onDone, busy }) {
  const [reason, setReason] = useState('')
  const [step, setStep] = useState(null) // null | 'cond'
  const [err, setErr] = useState(null)
  const [working, setWorking] = useState(false)
  const soft = res?.soft || []
  const condIssue = soft.includes('condition') || soft.includes('upgrade_new')
  const asset = res?.asset || {}
  async function fixCondition(cond) {
    setWorking(true); setErr(null)
    const { data: r, error } = await supabase.rpc('coolerco_pick_condition_fix', { p_route: routeId, p_case: caseNo, p_asset: asset.name, p_condition: cond,
      p_pick: kind === 'pick', p_how: how, p_client: crypto.randomUUID() })
    setWorking(false)
    if (error) return setErr(error.message)
    if (r?.error) return setErr(COND_ERR[r.error] || r.error)
    if (r?.ok) return onDone(`🔶 ${asset.bar_code} recorded as ${cond} (goes to COM) · ${kind === 'pick' ? 'picked' : 'chosen'}.`, true)
    onRetry?.(null, r) // still a mismatch (e.g. brand) → show the remaining problems
  }
  async function ask() {
    setWorking(true); setErr(null)
    const { data: r, error } = await supabase.rpc('coolerco_override_request', { p_route: routeId, p_case: caseNo, p_asset: asset.name, p_kind: kind, p_reason: reason })
    setWorking(false)
    if (error || r?.error) return setErr(COND_ERR[r?.error] || error?.message || r.error)
    onDone(`🙋 Sent to the supervisor — ${asset.bar_code} waits for approval.`, false)
  }
  return (
    <div style={{ marginTop: 6 }}>
      {condIssue && step !== 'cond' && <button type="button" className="btn btn-ghost btn-sm" style={{ marginBottom: 6 }} onClick={() => setStep('cond')}>🔶 Condition in COM is wrong?</button>}
      {condIssue && step === 'cond' && (
        <div style={{ marginBottom: 6 }}>
          <div style={{ fontSize: 11.5, marginBottom: 4 }}>COM says <b>{asset.condition}</b>. What is {asset.bar_code} really?</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{CONDITIONS.filter(c => c !== asset.condition).map(c =>
            <button key={c} type="button" className="btn btn-sm btn-primary" disabled={working} onClick={() => fixCondition(c)}>{c}</button>)}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setStep(null)}>Back</button></div>
          <div className="text3" style={{ fontSize: 10.5, marginTop: 3 }}>Saved as a scan with the real condition → sent to COM with the COM Touch sync.</div>
        </div>)}
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>{REASONS.filter(r => res?.can_override || r !== 'Approved by supervisor').map(r => <button key={r} type="button" className={`btn btn-sm ${reason === r ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setReason(r)}>{r}</button>)}</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <input className="field-ctrl" style={{ flex: 1 }} placeholder="Reason" value={reason} onChange={e => setReason(e.target.value)} />
        {res?.can_override
          ? <button type="button" className="btn btn-primary btn-sm" disabled={!reason.trim() || busy || working} onClick={() => onRetry(reason)}>{kind === 'pick' ? 'Pick anyway' : 'Choose with reason'}</button>
          : <button type="button" className="btn btn-primary btn-sm" disabled={!reason.trim() || working} onClick={ask}>🙋 Ask supervisor</button>}
      </div>
      {!res?.can_override && <div className="text3" style={{ fontSize: 10.5, marginTop: 3 }}>Only a supervisor may let a cooler through that doesn&rsquo;t match.</div>}
      {err && <div className="form-msg error" style={{ marginTop: 4 }}>{err}</div>}
    </div>
  )
}

// 🙋 One request on the board: supervisors approve / reject; others see it waiting
function OverrideRow({ o, lines, canDecide, onDone }) {
  const [busy, setBusy] = useState(false)
  const l = lines.find(x => x.route_id === o.route_id && x.case_number === o.case_number)
  async function decide(approve) {
    const note = approve ? '' : prompt('Why not? (the stock controller sees this)') || ''
    if (!approve && !note.trim()) return
    setBusy(true)
    const { data: r, error } = await supabase.rpc('coolerco_override_decide', { p_id: o.id, p_approve: approve, p_note: note || null })
    setBusy(false)
    onDone(error || r?.error ? { bad: true, t: COND_ERR[r?.error] || error?.message || r.error } : { t: approve ? `✅ Approved — ${o.bar_code} ${o.kind === 'pick' ? 'picked' : 'chosen'}.` : '🚫 Rejected.' })
  }
  return (
    <div className="pick-cand">
      <div style={{ minWidth: 0, fontSize: 11.5 }}>
        <div><b className="mono">{o.bar_code}</b> → {l?.point_of_sale || o.case_number} <span className="text3">({o.kind === 'pick' ? 'pick' : 'choose'})</span></div>
        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', margin: '2px 0' }}>{(o.problems || []).map(f => <Flag key={f} f={f} />)}</div>
        <div className="text3" style={{ fontSize: 10.5 }}>“{o.reason}” · {o.requested_label} · {new Date(o.requested_at).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}</div>
      </div>
      {canDecide ? <span style={{ display: 'flex', gap: 4 }}>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => decide(true)}>✅ Approve</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => decide(false)}>🚫</button></span>
        : <span className="tag tag-orange">⏳ waiting</span>}
    </div>)
}

// ✨ Options for one stop → select (asks a reason when the cooler doesn't fully match)
function Candidates({ line, onClose, onDone, onChanged }) {
  const [list, setList] = useState(null)
  const [pending, setPending] = useState(null) // { c, r } — select answer with problems
  const [err, setErr] = useState(null)
  useEffect(() => {
    if (!line) return
    setList(null); setPending(null); setErr(null)
    supabase.rpc('coolerco_pick_candidates', { p_route: line.route_id, p_case: line.case_number, p_limit: 12 })
      .then(({ data, error }) => { if (error) setErr(error.message); setList(data || []) })
  }, [line])
  async function select(c, why) {
    setErr(null)
    const { data: r, error } = await supabase.rpc('coolerco_pick_select', { p_route: line.route_id, p_case: line.case_number, p_asset: c.asset, p_reason: why || null })
    if (error) return setErr(error.message)
    if (r?.needs_reason || r?.needs_supervisor) { setPending({ c, r }); return }
    if (r?.blocked) return setErr('Not allowed: ' + (r.hard || []).map(f => FLAG[f]?.[1] || f).join(', '))
    if (!r?.ok) return setErr(r?.error || 'Not saved')
    onDone(`🎯 ${c.bar_code} chosen for ${line.point_of_sale}.`)
  }
  return (
    <Drawer open={!!line} onClose={onClose} title={line ? `Choose a cooler · stop ${line.stop_sequence ?? ''}` : ''} icon="✨">
      {line && <>
        <div className="req-box" style={{ marginBottom: 10, fontSize: 11.5 }}>
          <div><b>{line.point_of_sale}</b> <span className="mono text3">{line.case_number}</span></div>
          <div>Asked: {line.req_family_name || line.req_base} · {line.req_condition || 'any condition'} · {line.req_brand || 'any branding'}</div>
          {line.selected_asset && <div className="text3">Now: {line.selected_bar_code} ({line.selected_condition})</div>}
        </div>
        <div style={{ fontSize: 11.5, fontWeight: 600, margin: '2px 0 4px' }}>📷 Scan or type a cooler — it is picked for this stop</div>
        <PickScan key={line.case_number} day={line.route_date} line={line} onPicked={() => onChanged && onChanged()} />
        <div style={{ fontSize: 11.5, fontWeight: 600, margin: '8px 0 4px' }}>…or choose from the suggestions</div>
        {err && <div className="form-msg error">{err}</div>}
        {pending && (
          <div className="req-box" style={{ borderColor: 'var(--orange)', marginBottom: 10 }}>
            <div style={{ fontSize: 11.5, marginBottom: 4 }}><b>{pending.c.bar_code}</b> doesn&rsquo;t fully match: {(pending.r.soft || []).map(f => <Flag key={f} f={f} />)}</div>
            <Resolve res={pending.r} kind="select" routeId={line.route_id} caseNo={line.case_number}
              onRetry={(why, r2) => r2 ? setPending({ c: pending.c, r: r2 }) : select(pending.c, why)} onDone={t => onDone(t)} />
            <div className="modal-btns"><button className="btn btn-ghost btn-sm" onClick={() => setPending(null)}>Back</button></div>
          </div>)}
        {!list ? <div className="load-state"><span className="spinner" /> Finding coolers…</div> : !list.length ? (
          <div className="empty-state"><div className="empty-ico">🔍</div><div>No free Ready-to-Work cooler of this family in this warehouse.</div></div>
        ) : list.map((c, i) => (
          <div key={c.asset} className="pick-cand">
            <div style={{ minWidth: 0 }}>
              <div className="pick-codes"><span className="text3">Barcode</span> <b className="mono">{c.bar_code || '—'}</b> <span className="text3" style={{ marginLeft: 6 }}>SAP no</span> <b className="mono">{c.local_code || '—'}</b>{i === 0 && !c.upgrade_new && c.same_condition ? <span className="tag tag-green" style={{ marginLeft: 6 }}>Best match</span> : null}</div>
              <div className="text3 trunc" style={{ fontSize: 10.5 }}>{c.product_variant || c.product_base}{c.area ? ` · 📍 ${c.area}` : ''}</div>
              <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 2 }}>
                <span className={`tag tag-${condColor(c.condition)}`}>{c.condition}</span>
                {c.brand && <span className={`tag tag-${c.same_brand ? 'neutral' : 'orange'}`}>{c.brand}</span>}
                {c.upgrade_new && <Flag f="upgrade_new" />}
                {!c.same_condition && !c.upgrade_new && <Flag f="condition" />}
              </div>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => select(c)}>Choose</button>
          </div>))}
        {list && !line.selected_asset && <OutOfStock line={line} onDone={onDone} />}
      </>}
    </Drawer>
  )
}

// 🚫 Out of stock (script 063): no cooler for this Delivery / Replacement -> COM gets OUT OF STOCK (Magnum),
// the case goes to Action Required; nothing is loaded, so nothing is expected back.
function OutOfStock({ line, onDone }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState(null)
  if (!/deliver|replacement/i.test(line.case_type || '')) return null
  async function send() {
    setErr(null)
    const { data: r, error } = await supabase.rpc('coolerco_case_out_of_stock', { p_case: line.case_number, p_note: note || null })
    if (error) return setErr(/Could not find|does not exist/i.test(error.message) ? 'Out of stock needs database script 063.' : error.message)
    if (r?.skipped || r?.refused) return setErr(r.skipped || r.refused)
    onDone(`🚫 ${line.case_number} marked out of stock${r?.com_update ? ' — OUT OF STOCK queued for COM' : ''}; the case is on Action required.`)
  }
  return <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
    {!open ? <button className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>🚫 Out of stock — no suitable cooler</button> : <>
      <div style={{ fontSize: 11.5, marginBottom: 4 }}>Nothing can be picked for <b>{line.point_of_sale}</b>. COM gets <b>OUT OF STOCK</b> (Magnum) and the case goes to Action required.</div>
      <input className="field-ctrl" value={note} onChange={e => setNote(e.target.value)} placeholder="Note, e.g. no VISIMAX III A-New in RTW" />
      {err && <div className="form-msg error">{err}</div>}
      <div className="modal-btns"><button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Back</button><button className="btn btn-primary btn-sm" onClick={send}>🚫 Confirm out of stock</button></div>
    </>}
  </div>
}

// 📷 Scan to pick — camera (continuous) or hand scanner / typing. The scan finds its own stop.
function PickScan({ day, wh, onPicked, onClose, line = null }) {
  const [code, setCode] = useState('')
  const [cam, setCam] = useState(false)
  const [res, setRes] = useState(null) // last result + what was sent
  const [busy, setBusy] = useState(false)
  const timer = useRef(entryTimer())
  const inp = useRef(null)
  useEffect(() => { if (!line) inp.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function send(raw, how, extra = {}) {
    const k = String(raw || '').trim(); if (!k) return
    setBusy(true); setCode('')
    const args = { p_code: k, p_date: day, p_warehouse: line ? (line.warehouse_group || null) : whCaseName(wh), p_how: how,
      p_route: extra.route || line?.route_id || null, p_case: extra.case || line?.case_number || null,
      p_reason: extra.reason || null, p_client: crypto.randomUUID() }
    const { data: r, error } = await supabase.rpc('coolerco_pick_scan', args)
    setBusy(false)
    const out = error ? { result: 'error', message: error.message } : (r?.error ? { result: 'error', message: r.error } : r)
    const good = out.result === 'picked'
    buzz(!good); beep(!good && out.result !== 'choose_stop')
    setRes({ ...out, code: k, how, sent: extra })
    if (good) { onPicked(); if (how !== 'typed' && out.asset) labelAfterScan(out.asset) }
    if (!line) inp.current?.focus()
  }
  const again = extra => send(res.code, res.how, { route: res.sent.route, case: res.sent.case, ...extra })
  const tone = { picked: 'ok', choose_stop: 'ask', needs_reason: 'warn', needs_supervisor: 'warn', wrong_cooler: 'bad', blocked: 'bad', not_found: 'warn', no_stop: 'warn', error: 'bad' }[res?.result] || 'ask'

  const panel = res && (
    <div className={`pick-res ${tone}`}>
      {res.result === 'picked' && <><div className="pick-res-t">✅ Picked {res.asset?.bar_code || res.code}</div>
        <div>{res.stop ? <>Route {res.stop.route_number} · stop {res.stop.stop} · <b>{res.stop.store}</b></> : 'Already picked'}</div></>}
      {res.result === 'choose_stop' && <><div className="pick-res-t">❓ {res.asset?.bar_code} · {res.asset?.product_variant || res.asset?.product_base} · {res.asset?.condition}</div>
        <div style={{ marginBottom: 4 }}>Not chosen for a stop yet. Which stop is it for?</div>
        {(res.stops || []).map(s => <button key={s.case_number} type="button" className={`btn btn-sm ${s.match ? 'btn-primary' : 'btn-ghost'}`} style={{ margin: '0 4px 4px 0' }}
          onClick={() => send(res.code, res.how, { route: s.route_id, case: s.case_number })}>{s.route_number} · {s.stop ?? '—'} · {s.store}{s.match ? ' ✓' : ` (${s.req_condition || '?'})`}</button>)}</>}
      {res.result === 'wrong_cooler' && <><div className="pick-res-t">⛔ Wrong cooler</div>
        <div>This stop ({res.stop?.store}) is set for <b className="mono">{res.selected_bar_code}</b>. Put this one back{res.can_override ? ' — or swap with a reason:' : ' — or ask a supervisor to swap:'}</div></>}
      {['needs_reason', 'needs_supervisor'].includes(res.result) && <><div className="pick-res-t">⚠ {res.asset?.bar_code} doesn&rsquo;t fully match {res.stop?.store}</div>
        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>{(res.soft || []).map(f => <Flag key={f} f={f} />)}</div></>}
      {res.result === 'blocked' && <><div className="pick-res-t">⛔ Can&rsquo;t pick {res.asset?.bar_code}</div>
        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>{(res.hard || []).map(f => <Flag key={f} f={f} />)}</div><div className="text3">{res.asset?.place}</div></>}
      {res.result === 'no_stop' && <><div className="pick-res-t">🤷 No stop needs {res.asset?.bar_code || res.code} on {dayLabel(day)}</div><div>{res.asset?.product_base} · {res.asset?.condition} · {res.asset?.status}</div></>}
      {res.result === 'not_found' && <div className="pick-res-t">🔍 “{res.code}” not found — try the local code</div>}
      {res.result === 'error' && <div className="pick-res-t">⚠ {res.message}</div>}
      {['wrong_cooler', 'needs_reason', 'needs_supervisor'].includes(res.result) && (
        <Resolve key={res.code + res.result} res={res} kind="pick" how={res.how} busy={busy}
          routeId={res.route_id || res.sent.route} caseNo={res.case_number || res.sent.case}
          onRetry={(why, r2) => r2 ? setRes({ ...res, ...r2, result: r2.result || res.result }) : again({ reason: why, route: res.route_id || res.sent.route || null, case: res.case_number || res.sent.case || null })}
          onDone={(t, picked) => { setRes({ result: picked ? 'picked' : 'asked', message: t, asset: res.asset, stop: res.stop, code: res.code, how: res.how, sent: res.sent }); buzz(false); onPicked() }} />)}
      {res.result === 'asked' && <div className="pick-res-t">{res.message}</div>}
      {res.how === 'typed' && res.asset?.bar_code && res.result === 'picked' && <LabelPrompt asset={res.asset} reason={res.asset.bar_code.startsWith('11') ? 'lost' : 'never_labelled'} dark={cam} />}
    </div>)

  return (
    <div className="card" style={{ padding: 10, marginBottom: 10 }}>
      <form className="scan-find" style={{ marginBottom: res ? 8 : 0 }} onSubmit={e => { e.preventDefault(); send(code, timer.current.wasScanner(code.trim()) ? 'scanner' : 'typed') }}>
        <button type="button" className="btn btn-primary scan-cam-btn" onClick={() => setCam(true)}>📷 Scan</button>
        <div className="search-wrap"><span className="ico">📦</span>
          <input ref={inp} enterKeyHint="go" autoComplete="off" placeholder={line ? `Scan or type the cooler for stop ${line.stop_sequence ?? ''}` : `Scan a cooler to pick · ${WH_NAMES[wh]} · ${dayLabel(day)}`} value={code}
            onChange={e => { timer.current.onChange(e.target.value); setCode(e.target.value) }} /></div>
        {onClose && <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close scanning">✕</button>}
      </form>
      {!cam && panel}
      {cam && <CameraScan continuous paused={busy} onClose={() => setCam(false)} onResult={t => send(t, 'camera')}>{panel}</CameraScan>}
    </div>
  )
}
