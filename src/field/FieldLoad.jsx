import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import CameraScan, { codeCandidates } from '../components/CameraScan'
import { supabase } from '../lib/supabase'
import { queueAdd, queueAll, flushQueue, kvGet, kvSet } from '../lib/offline'
import { getGps } from '../lib/photos'

// 🚚 Load truck (script 069, Wanda 1 Dec 2026): before Start trip the driver scans every picked cooler onto the truck.
//  · The list = the coolers picked for this route's deliveries / replacements (RouteIQ preparation for Magnum,
//    CoolerCo picks for Tiger / Demo) — the same cooler shown on each stop.
//  · A scan is checked on the phone (works without signal): right cooler → ✅ ticked; any other cooler → ⛔ buzz, "do not load".
//  · Each scan is queued (coolerco_field_load_scans, id made on the phone) and checked again on the server, which writes the
//    load movement, moves a register cooler to the 🚚 truck bay, and ticks RouteIQ's "Packed" for Magnum on TEST/UAT.
//  · Start trip warns when coolers are still not scanned — it never blocks.
//  · 088 scan flow (Wanda 18 Dec): a case at "Load and store" with no pick takes ANY cooler of the requested model — the
//    load scan is the pick (the server checks the model and refuses another one). A case at "Store only" is not scanned
//    here: the warehouse counts it by model and the store scan is the pick.
const LOAD_TYPES = ['Deliver an Asset', 'Replacement of Asset']
const up = v => String(v || '').trim().toUpperCase()
const buzz = bad => { try { navigator.vibrate?.(bad ? [150, 80, 150, 80, 250] : 70) } catch { /* none */ } }
const cleanBase = b => String(b || '').replace(/^\s*[\w-]+\s*-\s*/, '')
const fmtTime = t => (t ? new Date(t).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' }) : '')

// coolers to load on one route: one per delivery / replacement stop
// flows = { case_number: level } (088, empty without it), byCase = trip cases (requested model)
export function loadItems(route, stops, byPrep, flows = {}, byCase = {}) {
  return stops.filter(s => s.route_id === route.id && LOAD_TYPES.includes(s.case_type)).map(s => {
    const p = byPrep[s.case_number]
    const codes = [p?.selected_bar_code, p?.selected_asset_name, p?.selected_local_code].filter(Boolean).map(up)
    const level = flows[s.case_number] || 'pick_load_store', picked = codes.length > 0
    return { stop: s, case_number: s.case_number, code: p?.selected_bar_code || p?.selected_asset_name || null, name: p?.selected_asset_name,
             base: p?.selected_product_base || byCase[s.case_number]?.requested_product_base, condition: p?.selected_condition, codes, picked, level,
             open: !picked && level === 'load_store', storeOnly: !picked && level === 'store_only' }
  })
}
export const toLoad = i => i.picked || i.open

// what is loaded: last good scan per case (server, saved copy for no signal) + scans still waiting on this phone
export function useRouteLoads(routeIds) {
  const key = 'loads:' + routeIds.join(',')
  const [server, setServer] = useState([])
  const [pending, setPending] = useState([])
  const [missing, setMissing] = useState(false)
  const readPending = useCallback(() => queueAll().then(q => setPending(q.filter(x => x.type === 'load_scan' && routeIds.includes(x.row.route_id)).map(x => ({ ...x.row, pending: true })))), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const readServer = useCallback(async () => {
    if (!routeIds.length) return
    if (!navigator.onLine) { const s = await kvGet(key); if (s) setServer(s); return }
    const { data, error } = await supabase.rpc('coolerco_route_loads', { p_routes: routeIds })
    if (error) { if (/does not exist|Could not find/i.test(error.message)) setMissing(true); const s = await kvGet(key); if (s) setServer(s); return }
    setServer(data || []); kvSet(key, data || [])
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { readServer(); readPending() }, [readServer, readPending])
  useEffect(() => {
    const h = () => { readPending(); setTimeout(readServer, 1500) } // after a send, re-read the server copy
    window.addEventListener('cc-queue', h)
    return () => window.removeEventListener('cc-queue', h)
  }, [readPending, readServer])
  const rows = useMemo(() => { const ids = new Set(server.map(r => r.id)); return [...server, ...pending.filter(r => !ids.has(r.id))] }, [server, pending])
  return { rows, missing, refresh: () => { readPending(); readServer() } }
}

export function loadedMap(rows) {
  const m = {}
  for (const r of rows) if (r.result !== 'wrong' && r.case_number) m[r.case_number] = r
  return m
}

export default function LoadTruck({ route, items, loads, driver, started }) {
  const loaded = loadedMap(loads.rows)
  const wrong = loads.rows.filter(r => r.result === 'wrong' && r.route_id === route.id)
  const picked = items.filter(toLoad) // picked coolers + "Load and store" cases (any cooler of the model)
  const opens = items.filter(i => i.open)
  const storeOnly = items.filter(i => i.storeOnly)
  const done = picked.filter(i => loaded[i.case_number]).length
  const all = picked.length > 0 && done === picked.length
  const [cam, setCam] = useState(false)
  const [last, setLast] = useState(null) // { ok, text }
  const [target, setTarget] = useState(null) // case_number of the cooler the driver tapped (scan / type that one)
  const [typed, setTyped] = useState('')
  const gps = useRef(null)
  const [open, setOpen] = useState(!started && !all)
  useEffect(() => { if (all) setOpen(false) }, [all])
  if (!items.length || loads.missing) return null

  async function save(scanned, item, how) {
    const row = {
      id: crypto.randomUUID(), route_id: route.id, case_number: item?.case_number || null, stop_id: item?.stop.id || null,
      scanned_code: scanned, how, scanned_at: new Date().toISOString(), driver_username: driver?.username || null,
      latitude: gps.current?.lat ?? null, longitude: gps.current?.lng ?? null, accuracy_m: gps.current?.acc ?? null,
      result: item ? 'ok' : 'wrong', reason: item ? null : 'not_picked_for_route',
    }
    await queueAdd({ type: 'load_scan', row }); flushQueue(); loads.refresh()
  }
  function onScan(raw, how = 'camera') {
    const keys = [...codeCandidates(raw), raw].map(up).filter(Boolean)
    let item = picked.find(i => i.codes.some(c => keys.includes(c)))
    // "Load and store": a cooler that is not picked for a stop goes to the stop tapped, else the first one still to load.
    // The server checks the model (and tries the other open stops) when the scan is sent.
    const again = !item && loads.rows.find(r => r.route_id === route.id && r.result !== 'wrong' && (keys.includes(up(r.scanned_code)) || keys.includes(up(r.asset))))
    if (again) { buzz(false); setLast({ ok: true, text: `✅ ${keys[0] || raw} is already loaded.` }); return }
    const free = opens.filter(i => !loaded[i.case_number])
    const asPick = !item && free.length > 0
    if (asPick) item = free.find(i => i.case_number === target) || free[0]
    const code = item && !asPick ? (item.code || keys[0]) : (keys[0] || raw)
    if (item && loaded[item.case_number]) { buzz(false); setLast({ ok: true, text: `✅ ${code} is already loaded (stop ${item.stop.stop_sequence ?? ''}).` }); return }
    if (!item) {
      buzz(true); setLast({ ok: false, text: `⛔ ${code} is not picked for this route — do not load it.` })
      save(code, null, how); return
    }
    buzz(false)
    const left = picked.filter(i => !loaded[i.case_number] && i.case_number !== item.case_number).length
    const other = target && target !== item.case_number ? picked.find(i => i.case_number === target) : null
    if (asPick) {
      setLast({ ok: true, text: `✅ ${code} loaded for stop ${item.stop.stop_sequence ?? ''} · ${item.stop.point_of_sale || ''}${item.base ? ` (${cleanBase(item.base)} asked)` : ''} — this scan is the pick. Another model is refused when it is sent.${left ? ` · ${left} to go` : ' · all loaded 🎉'}` })
      setTarget(null); save(code, item, how); return
    }
    setLast({ ok: true, text: `✅ ${code} loaded · stop ${item.stop.stop_sequence ?? ''} · ${item.stop.point_of_sale || ''}${other ? ` (that was stop ${item.stop.stop_sequence ?? ''}'s cooler — stop ${other.stop.stop_sequence ?? ''} is still to load)` : ''}${left ? ` · ${left} to go` : ' · all loaded 🎉'}` })
    if (!other) setTarget(null)
    save(code, item, how)
  }
  const startCam = (forCase = null) => { setLast(null); setTarget(forCase); setCam(true); getGps(4000).then(g => { gps.current = g }).catch(() => {}) }
  const todo = picked.filter(i => !loaded[i.case_number])
  const tgt = target ? picked.find(i => i.case_number === target) : null
  const sendTyped = () => { const t = typed.trim(); if (!t) return; setTyped(''); onScan(t, 'typed') }

  return (
    <details className={`f-fold f-load${all ? ' done' : ''}`} open={open} onToggle={e => setOpen(e.target.open)}>
      <summary>🚚 Load truck · <b>{done}/{picked.length}</b> loaded{items.length - picked.length - storeOnly.length > 0 ? ` · ${items.length - picked.length - storeOnly.length} not picked` : ''}{storeOnly.length ? ` · ${storeOnly.length} store only` : ''}{all ? ' ✅' : ''}</summary>
      {picked.length > 0 && !all && <button className="btn btn-primary f-scan-big" onClick={() => startCam()}>📷 Scan coolers onto the truck</button>}
      {last && <div className={`form-msg ${last.ok ? 'ok' : 'err'}`}>{last.text}</div>}
      <div className="f-load-list">
        {items.map(i => {
          const l = loaded[i.case_number]
          if (i.storeOnly) return (
            <div key={i.case_number} className="f-load-row">
              <span className="f-load-tick">📦</span>
              <div className="f-grow">
                <b>{cleanBase(i.base) || 'Cooler'}</b>
                <small>Stop {i.stop.stop_sequence ?? '—'} · {i.stop.point_of_sale}</small>
                <small className="text3">Store only: the warehouse counts this model onto the truck. Scan the cooler at the store.</small>
              </div>
            </div>)
          const can = i.picked || i.open
          return (
            <div key={i.case_number} className={`f-load-row${l ? ' ok' : !can ? ' warn' : ''}${target === i.case_number && !cam ? ' on' : ''}`}
              role={can && !l ? 'button' : undefined} tabIndex={can && !l ? 0 : undefined}
              onClick={() => { if (can && !l) { setTarget(target === i.case_number ? null : i.case_number); setTyped(''); setLast(null) } }}>
              <span className="f-load-tick">{l ? '✅' : can ? '⬜' : '⚠️'}</span>
              <div className="f-grow">
                <b className="mono">{l && i.open ? (l.scanned_code || l.asset) : i.code || (i.open ? `Any ${cleanBase(i.base) || 'cooler of the asked model'}` : 'Not picked yet')}</b>
                <small>Stop {i.stop.stop_sequence ?? '—'} · {i.stop.point_of_sale}{i.base ? ` · ${cleanBase(i.base)}` : ''}</small>
                {l && <small className="text3">Loaded {fmtTime(l.scanned_at)}{l.pending ? ' · ⏳ waiting to send' : ''}</small>}
                {i.open && !l && <small className="text3">Load and store: load any cooler of this model. The scan is the pick.</small>}
                {!can && <small className="f-asset-warn">The warehouse has not picked a cooler for this stop yet.</small>}
              </div>
              {can && !l && <span className="text3" style={{ fontSize: 18 }}>{target === i.case_number ? '▾' : '›'}</span>}
              {target === i.case_number && !l && !cam && (
                <div className="f-load-act" onClick={e => e.stopPropagation()}>
                  <button className="btn btn-primary" onClick={() => startCam(i.case_number)}>📷 Scan this cooler</button>
                  <form onSubmit={e => { e.preventDefault(); sendTyped() }} style={{ display: 'flex', gap: 6, flex: 1, minWidth: 180 }}>
                    <input className="field-ctrl" value={typed} onChange={e => setTyped(e.target.value)} placeholder="…or type the number on the label" enterKeyHint="go" autoComplete="off" style={{ flex: 1 }} />
                    <button className="btn btn-ghost" type="submit">Go</button>
                  </form>
                </div>)}
            </div>)
        })}
      </div>
      {wrong.length > 0 && <small className="text3" style={{ display: 'block', marginTop: 6 }}>⛔ Wrong coolers scanned: {wrong.map(w => w.scanned_code).join(', ')} — not loaded.{opens.length ? ' For "Load and store" stops this also means the cooler is not the asked model, not ready, or is in another warehouse.' : ''}</small>}
      <small className="text3" style={{ display: 'block', marginTop: 6 }}>Scan each cooler as it goes onto the truck. Works without signal — scans are sent later.</small>
      {cam && (
        <CameraScan continuous onClose={() => setCam(false)} onResult={t => onScan(t, 'camera')}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>🚚 {done}/{picked.length} loaded</div>
          {tgt && !loaded[tgt.case_number] && <div style={{ marginTop: 4, fontWeight: 600 }}>🎯 Scanning for stop {tgt.stop.stop_sequence ?? ''}: <span className="mono">{tgt.open ? `any ${cleanBase(tgt.base) || 'cooler of the asked model'}` : tgt.code}</span></div>}
          {last ? <div style={{ color: last.ok ? '#16a34a' : '#dc2626', fontWeight: 600, marginTop: 4 }}>{last.text}</div>
            : <div className="text3" style={{ marginTop: 4 }}>Point the camera at the cooler's barcode.</div>}
          {!all && todo.length > 0 && <div style={{ marginTop: 6 }}>
            <div className="text3" style={{ fontSize: 11 }}>Still to load — tap one to look for it:</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
              {todo.map(i => <button key={i.case_number} type="button" className={`chip-opt${target === i.case_number ? ' on' : ''}`} onClick={() => setTarget(i.case_number)}>
                {i.stop.stop_sequence ?? '—'} · <span className="mono">{i.open ? `any ${cleanBase(i.base).slice(0, 14)}` : String(i.code || '').slice(-10)}</span></button>)}
            </div>
            <form onSubmit={e => { e.preventDefault(); sendTyped() }} style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <input className="field-ctrl" value={typed} onChange={e => setTyped(e.target.value)} placeholder="Type a number if the label won't scan" enterKeyHint="go" autoComplete="off" style={{ flex: 1 }} />
              <button className="btn btn-ghost btn-sm" type="submit">Go</button>
            </form>
          </div>}
          {all && <button className="btn btn-primary" style={{ marginTop: 8, width: '100%' }} onClick={() => setCam(false)}>✅ All loaded — close</button>}
        </CameraScan>)}
    </details>
  )
}
