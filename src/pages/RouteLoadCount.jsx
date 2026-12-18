// 🔁 088: "Store only" scan flow - the warehouse counts coolers by model onto the truck, and the
// day-end check compares them with the coolers scanned at the stores plus the coolers brought back.
// Shows nothing without script 088 (the RPC is missing) or when the route has no "Store only" case.
import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'

const clean = b => String(b || '').replace(/^\s*\d+\s*[-–]\s*/, '') || '—'

export default function RouteLoadCount({ routeId }) {
  const [d, setD] = useState(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  useEffect(() => {
    let live = true
    supabase.rpc('coolerco_route_load_check', { p_route: routeId }).then(({ data, error }) => { if (live && !error) setD(data) })
    return () => { live = false }
  }, [routeId, tick])
  const lines = (d?.lines || []).filter(l => l.store_only > 0 || l.loaded > 0 || l.returned > 0)
  if (!lines.length) return null

  const save = async (base, kind, raw) => {
    const qty = raw === '' ? null : Math.max(0, parseInt(raw, 10) || 0)
    setBusy(base + kind); setErr(null)
    const { data, error } = await supabase.rpc('coolerco_route_load_count_set', { p_route: routeId, p_base: base, p_kind: kind, p_qty: qty })
    setBusy(null)
    if (error || data?.ok === false) setErr(error?.message || data?.error || 'Could not save the count')
    setTick(t => t + 1)
  }
  const box = (l, kind) => (
    <input key={kind + (l[kind] ?? '')} type="number" min="0" inputMode="numeric" className="field-ctrl" style={{ width: 64 }}
      defaultValue={l[kind] ?? ''} disabled={!d?.can_edit || busy === l.base + kind}
      onBlur={e => { if (e.target.value !== String(l[kind] ?? '')) save(l.base, kind, e.target.value) }} aria-label={`${kind} ${clean(l.base)}`} />)

  return (
    <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)' }}>
      <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>📦 Store only: load count and day-end check</div>
      <div className="text3" style={{ fontSize: 11, marginBottom: 6 }}>Count the coolers of each model onto the truck. At day end, add the coolers brought back. The gap should be 0.</div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th>Model</th><th>Store-only stops</th><th>Loaded</th><th>Scanned at stores</th><th>Brought back</th><th>Gap</th></tr></thead>
          <tbody>{lines.map(l => (
            <tr key={l.base}>
              <td style={{ fontSize: 11 }}>{clean(l.base)}</td>
              <td>{l.store_only}</td>
              <td>{box(l, 'loaded')}</td>
              <td>{l.delivered}</td>
              <td>{box(l, 'returned')}</td>
              <td><span className={`tag tag-${l.gap === 0 ? 'green' : 'orange'}`}>{l.gap ?? '—'}</span></td>
            </tr>))}</tbody>
        </table>
      </div>
      {(d?.mismatches || []).length > 0 && <div className="form-msg err" style={{ marginTop: 6 }}>⛔ Wrong model scanned at a store: {d.mismatches.map(m => `${m.case} (${m.asset || '?'})`).join(', ')}</div>}
      {err && <div className="form-msg err" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  )
}
