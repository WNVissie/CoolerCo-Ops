import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'

// 🔁 Scan flow per client (script 088, Wanda 18 Dec 2026). One level per client, with a warehouse override.
// The level is checked per case on the truck, so one truck can carry cases of clients on different levels.
// No row = today's flow (pick, load and store), so nothing changes until a level is chosen here.
export const FLOW_LEVELS = [
  { code: 'pick_load_store', label: 'Pick, load and store', short: 'Pick · load · store',
    text: 'Today. The warehouse picks a specific cooler, the driver scans it onto the truck and at the store.' },
  { code: 'load_store', label: 'Load and store', short: 'Load · store',
    text: 'No specific pick. The driver loads any cooler of the requested model; the load scan is the pick (ASSET PICKED goes to COM then).' },
  { code: 'store_only', label: 'Store only', short: 'Store only',
    text: 'No pick and no load scan. The warehouse counts coolers by model per route; the store scan checks the model and is the pick; a day-end check compares the count with store scans plus coolers returned.' },
]
export const flowLabel = c => FLOW_LEVELS.find(l => l.code === c)?.short || 'Pick · load · store'

export default function ScanFlow() {
  const [d, setD] = useState(null)
  const [missing, setMissing] = useState(false)
  const [msg, setMsg] = useState(null)
  const [add, setAdd] = useState({ client: '', wh: '', level: 'load_store' })
  const load = useCallback(() => {
    supabase.rpc('coolerco_scan_flows').then(({ data, error }) => {
      if (error) { if (/Could not find|does not exist/i.test(error.message)) setMissing(true); else setMsg({ t: 'err', s: error.message }) } else setD(data)
    })
  }, [])
  useEffect(() => { load() }, [load])
  if (missing) return <div className="text3">Scan flow needs database script 088. Until then every client uses today's flow (pick, load and store).</div>
  if (!d) return msg ? <div className={`form-msg ${msg.t}`}>{msg.s}</div> : <span className="spinner" />

  const save = async (client, wh, level, what) => {
    const lv = FLOW_LEVELS.find(l => l.code === level)
    if (level && !confirm(`${what}: ${lv?.label}?\n\n${lv?.text}`)) return
    if (!level && !confirm(`${what}: back to ${wh ? 'the client default' : "today's flow (pick, load and store)"}?`)) return
    const { error } = await supabase.rpc('coolerco_scan_flow_set', { p_client: client, p_wh: wh || null, p_level: level || null })
    setMsg(error ? { t: 'err', s: error.message } : { t: 'ok', s: `Saved ${what}.` })
    load()
  }
  const row = (client, wh) => d.rows.find(r => r.client === client && (r.warehouse || null) === (wh || null))
  const whName = c => d.warehouses.find(w => w.code === c)?.name || c
  const can = !!d.can_edit

  return (
    <div>
      {msg && <div className={`form-msg ${msg.t}`}>{msg.s}</div>}
      <div className="text3" style={{ fontSize: 12, marginBottom: 8 }}>
        {FLOW_LEVELS.map(l => <div key={l.code}><b>{l.label}:</b> {l.text}</div>)}
        <div style={{ marginTop: 4 }}>A warehouse override wins over the client default. {can ? '' : 'Only administrators change this.'}</div>
      </div>
      <table className="tbl" style={{ width: '100%' }}>
        <thead><tr><th>Client</th><th>Client default</th><th>Warehouse overrides</th></tr></thead>
        <tbody>
          {d.clients.map(c => {
            const def = row(c.code, null)
            const overrides = d.rows.filter(r => r.client === c.code && r.warehouse)
            return (
              <tr key={c.code}>
                <td><b>{c.name || c.code}</b><br /><small className="text3">{c.code}{c.system_of_record === 'external' ? ' · COM' : ''}</small></td>
                <td>
                  <select className="field-ctrl" disabled={!can} value={def?.level || ''} onChange={e => save(c.code, null, e.target.value, `${c.name || c.code} default`)}>
                    <option value="">Pick, load and store (today)</option>
                    {FLOW_LEVELS.filter(l => l.code !== 'pick_load_store').map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                  </select>
                  {def && <small className="text3" style={{ display: 'block' }}>{def.updated_by} · {new Date(def.updated_at).toLocaleDateString('en-ZA')}</small>}
                </td>
                <td>
                  {overrides.length === 0 && <small className="text3">None</small>}
                  {overrides.map(o => (
                    <div key={o.warehouse} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ minWidth: 120 }}>{whName(o.warehouse)}</span>
                      <select className="field-ctrl" disabled={!can} value={o.level} onChange={e => save(c.code, o.warehouse, e.target.value, `${c.name || c.code} at ${whName(o.warehouse)}`)}>
                        {FLOW_LEVELS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                      {can && <button className="btn btn-ghost btn-sm" title="Remove the override" onClick={() => save(c.code, o.warehouse, null, `${c.name || c.code} at ${whName(o.warehouse)}`)}>✕</button>}
                    </div>))}
                </td>
              </tr>)
          })}
        </tbody>
      </table>
      {can && (
        <form style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}
          onSubmit={e => { e.preventDefault(); if (add.client && add.wh) save(add.client, add.wh, add.level, `${add.client} at ${whName(add.wh)}`) }}>
          <b style={{ fontSize: 12 }}>Add a warehouse override:</b>
          <select className="field-ctrl" value={add.client} onChange={e => setAdd(a => ({ ...a, client: e.target.value }))}>
            <option value="">Client…</option>{d.clients.map(c => <option key={c.code} value={c.code}>{c.name || c.code}</option>)}
          </select>
          <select className="field-ctrl" value={add.wh} onChange={e => setAdd(a => ({ ...a, wh: e.target.value }))}>
            <option value="">Warehouse…</option>{d.warehouses.map(w => <option key={w.code} value={w.code}>{w.name}</option>)}
          </select>
          <select className="field-ctrl" value={add.level} onChange={e => setAdd(a => ({ ...a, level: e.target.value }))}>
            {FLOW_LEVELS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
          <button className="btn btn-primary btn-sm" type="submit" disabled={!add.client || !add.wh}>Save</button>
        </form>)}
    </div>
  )
}
