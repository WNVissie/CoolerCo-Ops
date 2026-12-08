import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import Topbar from '../components/Topbar'
import { supabase } from '../lib/supabase'
import { num, WAREHOUSES, WH_NAMES } from '../lib/helpers'

// 🧾 Stock recon (script 085) — Magnum coolers: what CoolerCo did vs what COM shows.
// Like a bank recon: CoolerCo = the cash book (every step as it happens), COM = the bank statement (4 downloads a day).
// ✅ matched · ⏳ timing (a step not yet sent / not yet Done in COM explains it) · ⚠️ flagged (nothing explains it, or stuck > 1 day).
// Runs by itself every day at 21:30 (after the 21:00 COM download); ▶ Run now for a check during the day.
const RES = { matched: ['✅', 'Matched', 'tag-green'], timing: ['⏳', 'Timing', 'tag-orange'], flagged: ['⚠️', 'Flagged', 'tag-red'] }
const t = v => (v ? new Date(v).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const csv = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }

export default function StockRecon() {
  const [runs, setRuns] = useState(null)
  const [err, setErr] = useState(null)
  const [run, setRun] = useState(null)
  const [lines, setLines] = useState(null)
  const [signs, setSigns] = useState([])
  const [res, setRes] = useState('flagged')
  const [wh, setWh] = useState('')
  const [runWh, setRunWh] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const loadRuns = useCallback(() => {
    supabase.from('coolerco_recon_runs').select('*').order('run_at', { ascending: false }).limit(30).then(({ data, error }) => {
      if (error) { setErr(/coolerco_recon_runs|does not exist|schema cache/i.test(error.message) ? 'The stock recon needs database script 085.' : error.message); setRuns([]); return }
      setRuns(data || []); setRun(r => r ? (data || []).find(x => x.id === r.id) || r : (data || [])[0] || null)
    })
  }, [])
  useEffect(() => { loadRuns() }, [loadRuns])

  const loadLines = useCallback(() => {
    if (!run) return
    setLines(null)
    Promise.all([
      supabase.from('coolerco_recon_lines').select('*').eq('run_id', run.id).order('result').order('warehouse_code').limit(5000),
      supabase.from('coolerco_recon_signoffs').select('*').eq('run_id', run.id),
    ]).then(([l, s]) => { setLines(l.data || []); setSigns(s.data || []) })
  }, [run])
  useEffect(() => { loadLines() }, [loadLines])

  const runNow = async () => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.rpc('coolerco_recon_run', { p_kind: 'manual', p_warehouse: runWh || null })
    setBusy(false)
    if (error) return setMsg({ bad: true, t: error.message })
    setMsg({ t: '▶ Recon done — see the newest run below.' }); setRun(null); loadRuns()
  }
  const resolve = async l => {
    const note = prompt(`What was done for ${l.bar_code || l.asset}?\n(e.g. "fixed in COM", "step sent again", "cooler found in bay ORANGE")`)
    if (!note) return
    const { error } = await supabase.rpc('coolerco_recon_resolve', { p_line: l.id, p_note: note })
    if (error) return alert(error.message)
    loadLines()
  }
  const signOff = async w => {
    const open = (lines || []).filter(l => (l.warehouse_code || '—') === w && l.result === 'flagged' && !l.resolved_at).length
    const note = prompt(`Sign off ${WH_NAMES[w] || w} for this run?${open ? `\n⚠ ${open} flag(s) are still open — say why.` : ''}\n\nNote (optional):`, '')
    if (note === null) return
    const { error } = await supabase.rpc('coolerco_recon_signoff', { p_run: run.id, p_warehouse: w, p_note: note })
    if (error) return alert(error.message)
    loadLines()
  }

  const byWh = useMemo(() => {
    const m = {}
    for (const l of lines || []) { const w = (m[l.warehouse_code || '—'] ||= { code: l.warehouse_code || '—', matched: 0, timing: 0, flagged: 0, open: 0 }); w[l.result]++; if (l.result === 'flagged' && !l.resolved_at) w.open++ }
    return Object.values(m).sort((a, b) => b.flagged - a.flagged || a.code.localeCompare(b.code))
  }, [lines])
  const shown = (lines || []).filter(l => (!res || l.result === res) && (!wh || (l.warehouse_code || '—') === wh))

  const exportCsv = () => {
    const head = ['Result', 'Warehouse', 'Barcode', 'SAP no', 'AST', 'Case', 'Case type', 'CoolerCo did', 'When', 'CoolerCo expects', 'COM location', 'COM status', 'COM place', 'Reason', 'Resolved', 'Resolution']
    const rows = shown.map(l => [l.result, l.warehouse_code, l.bar_code, l.local_code, l.asset, l.case_number, l.case_type, l.cc_event, t(l.cc_at), l.cc_expect, l.com_location, l.com_status, l.com_place, l.reason, t(l.resolved_at), l.resolution])
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['﻿' + [head, ...rows].map(r => r.map(csv).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    a.download = `CoolerCo_stock_recon_${(run?.run_at || '').slice(0, 10)}_${res || 'all'}.csv`; a.click()
  }

  return (
    <>
      <Topbar title="Stock recon" sub="Magnum coolers · what CoolerCo did vs what COM shows · day end 21:30 (after the 21:00 COM download)"
        actions={<Link to="/stock" className="btn btn-ghost btn-sm">📊 Asset Stock</Link>} />
      <div className="page-content">
        {err && <div className="form-msg error">{err}</div>}
        <div className="filters" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select className="field-ctrl" style={{ width: 'auto' }} value={runWh} onChange={e => setRunWh(e.target.value)} aria-label="Warehouse to check">
            <option value="">All warehouses</option>
            {WAREHOUSES.map(w => <option key={w} value={w}>{WH_NAMES[w]} · {w}</option>)}
          </select>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={runNow}>{busy ? 'Checking…' : '▶ Run recon now'}</button>
          <span className="text3" style={{ fontSize: 11 }}>✅ matched · ⏳ timing = a CoolerCo step not yet in COM (clears by itself) · ⚠️ flagged = needs someone (or stuck for more than a day)</span>
        </div>
        {msg && <div className={`form-msg ${msg.bad ? 'error' : 'success'}`}>{msg.t}</div>}

        {runs?.length > 0 && (
          <div className="chip-row" style={{ margin: '8px 0' }}>
            {runs.map(r => (
              <button key={r.id} className={`chip-opt${run?.id === r.id ? ' on' : ''}`} onClick={() => setRun(r)} title={`Compared with COM data of ${t(r.com_data_at)}`}>
                {r.kind === 'day_end' ? '🌙' : '▶'} {t(r.run_at)}{r.warehouse_code ? ` · ${r.warehouse_code}` : ''} · ✅{r.matched} ⏳{r.timing} ⚠️{r.flagged}
              </button>))}
          </div>)}
        {runs && !runs.length && !err && <div className="notice">No recon yet. The first day-end run is tonight at 21:30, or press ▶ Run recon now.</div>}

        {run && (
          <>
            <div className="text3" style={{ fontSize: 11, marginBottom: 6 }}>
              {run.kind === 'day_end' ? '🌙 Day-end run' : '▶ Run by hand'} at {t(run.run_at)} · coolers CoolerCo touched since {t(run.window_from)} · COM data of {t(run.com_data_at)}
            </div>
            <div className="wh-grid">
              {byWh.map(w => { const s = signs.find(x => x.warehouse_code === w.code); return (
                <div key={w.code} className={`card wh-card${wh === w.code ? ' on' : ''}`} style={{ padding: 10, cursor: 'pointer' }} onClick={() => setWh(wh === w.code ? '' : w.code)}>
                  <div className="card-title">🏢 {WH_NAMES[w.code] || w.code} <span className="text3" style={{ fontWeight: 400 }}>· {w.code}</span></div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    <span className="tag tag-green">✅ {w.matched}</span><span className="tag tag-orange">⏳ {w.timing}</span><span className="tag tag-red">⚠️ {w.flagged}{w.open !== w.flagged ? ` (${w.open} open)` : ''}</span>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 11 }}>
                    {s ? <span className="text3">✍️ Signed off by {s.signed_by_label} · {t(s.signed_at)}{s.note ? ` · ${s.note}` : ''}</span>
                      : <button className="btn btn-ghost btn-sm" onClick={e => { e.stopPropagation(); signOff(w.code) }}>✍️ Sign off</button>}
                  </div>
                </div>) })}
            </div>

            <div className="filters" style={{ gap: 6, alignItems: 'center', margin: '8px 0' }}>
              <div className="seg">
                {[['flagged', '⚠️ Flagged'], ['timing', '⏳ Timing'], ['matched', '✅ Matched'], ['', 'All']].map(([k, l]) => (
                  <button key={k} className={`seg-btn${res === k ? ' on' : ''}`} onClick={() => setRes(k)}>{l}</button>))}
              </div>
              {wh && <button className="btn btn-ghost btn-sm" onClick={() => setWh('')}>✕ {wh}</button>}
              <span className="text3" style={{ fontSize: 11 }}>{num(shown.length)} cooler(s)</span>
              <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} disabled={!shown.length} onClick={exportCsv}>⬇ Excel (CSV)</button>
            </div>

            {!lines && <div className="load-state"><span className="spinner" /> Loading…</div>}
            {lines && (
              <div className="table-wrap"><table className="tbl">
                <thead><tr><th /><th>Cooler</th><th>Case</th><th>CoolerCo did</th><th>CoolerCo expects</th><th>COM shows</th><th>Why</th><th /></tr></thead>
                <tbody>
                  {shown.map(l => { const [ic, , cls] = RES[l.result]; return (
                    <tr key={l.id} style={l.resolved_at ? { opacity: 0.55 } : undefined}>
                      <td><span className={`tag ${cls}`}>{ic}</span></td>
                      <td className="mono" style={{ fontSize: 11 }}><b>{l.bar_code || '—'}</b><br />SAP {l.local_code || '—'}<br /><span className="text3">{l.asset}</span></td>
                      <td className="mono" style={{ fontSize: 11 }}>{l.case_number || '—'}<br /><span className="text3">{l.case_type}</span></td>
                      <td style={{ fontSize: 11.5 }}>{l.cc_event}<br /><span className="text3">{t(l.cc_at)}</span></td>
                      <td style={{ fontSize: 11.5 }}>{l.cc_expect}</td>
                      <td style={{ fontSize: 11.5 }}>{l.com_location || '—'} · {l.com_status || '—'}<br /><span className="text3">{l.com_place}</span></td>
                      <td style={{ fontSize: 11.5 }}>{l.reason || ''}{l.resolved_at && <div className="text3">✔ {l.resolution} · {t(l.resolved_at)}</div>}</td>
                      <td>{l.result === 'flagged' && !l.resolved_at && <button className="btn btn-ghost btn-sm" onClick={() => resolve(l)}>✔ Resolve</button>}</td>
                    </tr>) })}
                  {!shown.length && <tr><td colSpan={8} className="text3" style={{ padding: 12 }}>Nothing here{res === 'flagged' ? ' — no flags 🎉' : ''}.</td></tr>}
                </tbody>
              </table></div>)}
          </>)}
      </div>
    </>
  )
}
