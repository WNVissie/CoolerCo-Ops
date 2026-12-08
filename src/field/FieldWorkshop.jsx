import { useState, useEffect, useCallback, lazy, Suspense } from 'react'
import { supabase } from '../lib/supabase'
import { lookupAsset } from './fieldStops'

// 🛠 Workshop repairs on the phone (script 083): open Repair at Workshop / Decal @WH cases of the technician's
// warehouse(s). Same job card as a repair at the store (cooler check, fault, repairs, spares, photos), without the
// store / customer / signature, and with the closure reasons of the case type (e.g. Completed, Lack of material,
// Repair failed). The office can close for the technician on the case screen (✅ Close case).
const FieldJobCard = lazy(() => import('./FieldJobCard'))
const d = v => (v ? new Date(v).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) : '')

export default function FieldWorkshop() {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState(null)
  const [q, setQ] = useState('')
  const [card, setCard] = useState(null) // { c, outcomes, assets }
  const [opening, setOpening] = useState(null)
  const [msg, setMsg] = useState(null)
  const driver = (() => { try { return JSON.parse(localStorage.getItem('cc_field_driver')) } catch { return null } })()

  const load = useCallback(() => {
    setErr(null)
    supabase.rpc('coolerco_field_workshop_cases').then(({ data, error }) => {
      if (error) { setErr(/Could not find|does not exist/i.test(error.message) ? 'Workshop repairs need database script 083.' : error.message); setRows([]) }
      else setRows(data || [])
    })
  }, [])
  useEffect(() => { load() }, [load])

  const open = async c => {
    setOpening(c.case_number); setMsg(null)
    const [o, a] = await Promise.all([
      supabase.rpc('coolerco_field_workshop_outcomes', { p_case: c.case_number }),
      c.asset_repaired ? lookupAsset(c.asset_repaired) : Promise.resolve(null),
    ])
    setOpening(null)
    const outcomes = o.data?.outcomes?.length ? o.data.outcomes
      : [{ key: 'completed', kind: 'done', label: 'Completed' }, { key: 'LACK_MATERIAL', kind: 'not_done', label: 'Lack of material' }, { key: 'REPAIR_FAILED', kind: 'not_done', label: 'Repair failed', needs_note: true }]
    setCard({ c, outcomes, assets: a?.asset ? { [c.asset_repaired]: a.asset } : {} })
  }

  const t = q.trim().toLowerCase()
  const list = (rows || []).filter(r => !t || [r.case_number, r.asset_repaired, r.warehouse, r.client_code].some(v => (v || '').toLowerCase().includes(t)))

  if (card) {
    const { c } = card
    return (
      <Suspense fallback={<div className="f-pad">Loading…</div>}>
        <FieldJobCard workshop outcomes={card.outcomes} driver={driver} assets={card.assets}
          stop={{ id: null, route_id: null, case_number: c.case_number, case_type: c.case_type, point_of_sale: `🛠 ${c.warehouse || 'Workshop'}`, pos_local_code: c.pos_local_code || null }}
          kase={{ asset_repaired: c.asset_repaired }} prep={null} contact={null}
          onCancel={() => setCard(null)}
          onDone={() => { setCard(null); setMsg(`✅ Job card saved for ${c.case_number}. It is sent when there is signal; the office sees it at once.`); setTimeout(load, 3000) }} />
      </Suspense>
    )
  }

  return (
    <div className="f-pad">
      <div className="f-hello"><strong>🛠 Workshop repairs</strong><small>Open repairs in your workshop · tap one to fill in the job card</small></div>
      {msg && <div className="form-msg success" style={{ marginBottom: 8 }}>{msg}</div>}
      <div className="f-row" style={{ gap: 6, marginBottom: 8 }}>
        <input className="field-ctrl f-grow" placeholder="Search case, cooler or warehouse" value={q} onChange={e => setQ(e.target.value)} />
        <button className="btn btn-ghost btn-sm" onClick={load}>↻</button>
      </div>
      {err && <div className="form-msg err">{err}</div>}
      {!rows && <div className="text3">Loading…</div>}
      {rows && !list.length && !err && <div className="text3">No open workshop repairs{t ? ' for that search' : ''}.</div>}
      {list.slice(0, 200).map(r => (
        <button key={r.case_number} className="f-tile" onClick={() => open(r)} disabled={!!opening}>
          <span className="f-tile-ico">{r.case_type === 'Decal @WH' ? '🏷' : '🛠'}</span>
          <span className="f-grow">
            <strong className="mono">{r.case_number}</strong>
            <small>{r.case_type} · {r.status_reason}{r.client_code !== 'MAGNUM' ? ` · ${r.client_code}` : ''} · {r.warehouse || '—'}</small>
            <small className="mono">{r.asset_repaired || 'no cooler on the case'}{r.created_on ? ` · logged ${d(r.created_on)}` : ''}</small>
          </span>
          <span className="f-tile-go">{opening === r.case_number ? '…' : '›'}</span>
        </button>
      ))}
      {list.length > 200 && <div className="text3" style={{ fontSize: 11 }}>Showing 200 of {list.length} — search to narrow down.</div>}
    </div>
  )
}
