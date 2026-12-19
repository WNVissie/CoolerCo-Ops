import { useState, useEffect, useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Topbar from '../components/Topbar'
import Drawer from '../components/Drawer'
import CaseActions from '../components/CaseActions'
import { supabase } from '../lib/supabase'
import { fmt, num, statusColor, CASE_TYPE_ICON, WH_NAMES, whCaseName } from '../lib/helpers'

// Case flags (server-side — scripts 021 + 090):
//   🧹 Open duplicate workshop cases (090): an OPEN Repair at Workshop whose previous Repair at Workshop on the asset is SOLVED,
//      with no other case in between, no date limit — the ones to cancel. Tick them → 🚫 Queue COM cancel puts
//      CANCELATION REQUESTED BY USER on the COM upload queue (Workshop file on COM uploads). CoolerCo never changes COM itself.
//   🔁 Repeat workshop repair: a Repair at Workshop that follows a SOLVED Repair at Workshop on the same asset,
//      with no other case on that asset in between (follow-on created in the period, default 3 months).
//   👯 Two open cases on one asset: the one-case-per-asset rule should stop this — these slipped through.
const TABS = [
  { key: 'cancel', icon: '🧹', label: 'Open duplicate workshop cases', color: 'red',
    help: 'Open Repair at Workshop where the previous Repair at Workshop on the asset is Solved, with no case in between. These are the ones to cancel.' },
  { key: 'repeat', icon: '🔁', label: 'Repeat workshop repairs (all statuses)', color: 'orange',
    help: 'A Repair at Workshop that follows a SOLVED Repair at Workshop on the same asset, with no other case on that asset in between.' },
  { key: 'dup', icon: '👯', label: 'Two open cases on one asset', color: 'red',
    help: 'Assets with more than one open case at the same time (COM and CoolerCo). The one-case rule should stop this.' },
]
const PAGE = 100
const monthsAgo = n => { const d = new Date(); d.setMonth(d.getMonth() - n); return d.toLocaleDateString('en-CA') }
const CANCEL_STEP = { to_send: ['orange', '⏳ cancel queued'], exported: ['blue', '📤 cancel in a COM file'], done: ['green', '✅ cancel done in COM'] }
const needsScript = e => (/does not exist|Could not find/i.test(e.message) ? 'This report needs database script 021 — not applied on this database yet.' : e.message)
// Clicking a case number opens a pop-out: summary + Open in COM / Cancel (CoolerCo cases) + open the full case
const CaseLink = ({ no, onOpen }) => <button className="linkish mono" onClick={() => onOpen(no)} title="Case actions">{no}</button>

function CasePop({ no, onClose, onChanged }) {
  const [c, setC] = useState(null)
  useEffect(() => {
    if (!no) return
    setC(null)
    const cols = 'case_number,case_type,status_reason,point_of_sale,pos_local_code,warehouse_workshop,created_on,service_closure_date,asset_repaired,asset_removed,asset_delivered,mapped_asset'
    Promise.all([
      supabase.from('cases').select(cols + ',sla_status').eq('case_number', no).maybeSingle(),
      supabase.from('coolerco_cases').select(cols).eq('case_number', no).maybeSingle(),
    ]).then(([a, b]) => setC(a.data || b.data || {}))
  }, [no])
  const asset = c && (c.asset_repaired || c.asset_removed || c.asset_delivered || c.mapped_asset)
  return (
    <Drawer open={!!no} onClose={onClose} title={no || 'Case'} icon={CASE_TYPE_ICON[c?.case_type] || '🔧'}>
      {!c ? <div className="load-state"><span className="spinner" /> Loading…</div> : (
        <div>
          <div className="chip-row">
            {c.case_type && <span className="tag tag-neutral">{c.case_type}</span>}
            {c.status_reason && <span className={`tag tag-${statusColor(c.status_reason)}`}>{c.status_reason}</span>}
          </div>
          <div className="dl-grid" style={{ margin: '8px 0' }}>
            <div className="dl-field"><div className="lbl">Store</div><div className="val">{c.point_of_sale || '—'} <span className="mono text3">{c.pos_local_code}</span></div></div>
            <div className="dl-field"><div className="lbl">Warehouse</div><div className="val">{(c.warehouse_workshop || '—').replace(/^RTMA /, '')}</div></div>
            <div className="dl-field"><div className="lbl">Created</div><div className="val">{fmt(c.created_on)}</div></div>
            <div className="dl-field"><div className="lbl">Closed</div><div className="val">{fmt(c.service_closure_date) || '—'}</div></div>
            <div className="dl-field"><div className="lbl">Asset</div><div className="val mono">{asset || '—'}</div></div>
          </div>
          <CaseActions caseNumber={no} onChanged={onChanged} />
          <div style={{ marginTop: 12 }}>
            <Link className="btn btn-ghost btn-sm" to={`/cases?case=${encodeURIComponent(no)}`}>📂 Open full case</Link>
          </div>
        </div>
      )}
    </Drawer>
  )
}

export default function CaseFlags() {
  const [params, setParams] = useSearchParams()
  const tab = ['dup', 'repeat'].includes(params.get('tab')) ? params.get('tab') : 'cancel'
  const [since, setSince] = useState(() => monthsAgo(3))
  const [wh, setWh] = useState('')
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [repeat, setRepeat] = useState(null)
  const [dup, setDup] = useState(null)
  const [err, setErr] = useState(null)
  const [tick, setTick] = useState(0)
  const [pop, setPop] = useState(null)
  const [cancel, setCancel] = useState(null)        // open duplicate workshop cases (090)
  const [cancelMissing, setCancelMissing] = useState(false)
  const [sel, setSel] = useState([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  // Both reports load together (parallel); the counts on the cards stay right whichever tab is open
  useEffect(() => {
    let live = true
    setRepeat(null); setDup(null); setCancel(null); setErr(null); setShown(PAGE); setSel([])
    const w = wh ? whCaseName(wh) : null
    Promise.all([
      supabase.rpc('coolerco_repeat_workshop_repairs', { p_since: since, p_warehouse: w }),
      supabase.rpc('coolerco_duplicate_open_cases', { p_warehouse: w }),
      supabase.rpc('coolerco_duplicate_workshop_cases', { p_warehouse: w }),
    ]).then(([a, b, c]) => {
      if (!live) return
      if (a.error || b.error) setErr(needsScript(a.error || b.error))
      setRepeat(a.data || []); setDup(b.data || [])
      // the cancel tab needs script 090; without it the other two tabs keep working
      setCancelMissing(!!c.error && /does not exist|Could not find/i.test(c.error.message))
      if (c.error && !/does not exist|Could not find/i.test(c.error.message)) setErr(c.error.message)
      setCancel(c.data || [])
    })
    return () => { live = false }
  }, [since, wh, tick])

  const s = q.trim().toLowerCase()
  const has = vals => !s || vals.some(v => String(v || '').toLowerCase().includes(s))
  const repeatList = useMemo(() => (repeat || []).filter(r => has([r.asset, r.bar_code, r.local_code, r.first_case, r.second_case, r.product_base])), [repeat, s]) // eslint-disable-line react-hooks/exhaustive-deps
  const dupList = useMemo(() => (dup || []).filter(r => has([r.asset, r.bar_code, r.local_code, r.product_base, ...(r.cases || []).flatMap(c => [c.case_number, c.point_of_sale])])), [dup, s]) // eslint-disable-line react-hooks/exhaustive-deps
  const cancelList = useMemo(() => (cancel || []).filter(r => has([r.asset, r.bar_code, r.local_code, r.first_case, r.case_number, r.product_base])), [cancel, s]) // eslint-disable-line react-hooks/exhaustive-deps
  const toCancel = useMemo(() => (cancel || []).filter(r => !r.queued_status).length, [cancel])
  const pickable = cancelList.filter(r => !r.queued_status).map(r => r.case_number)
  const toggle = no => setSel(v => (v.includes(no) ? v.filter(x => x !== no) : [...v, no]))
  const assetsRepeated = useMemo(() => new Set((repeat || []).map(r => r.asset)).size, [repeat])
  const list = tab === 'cancel' ? cancelList : tab === 'repeat' ? repeatList : dupList
  const loading = tab === 'cancel' ? !cancel : tab === 'repeat' ? !repeat : !dup

  async function queueCancel() {
    const n = sel.length
    if (!n || !confirm(`Put CANCELATION REQUESTED BY USER on the COM upload queue for ${n} case${n === 1 ? '' : 's'}?\n\nNothing changes in COM until you download the Workshop file on COM uploads and import it in COM.`)) return
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('coolerco_com_queue_duplicate_cancel', { p_cases: sel, p_note: null })
    setBusy(false)
    if (error || data?.error) {
      setMsg({ t: 'err', s: error?.message || (data.error === 'not_allowed' ? 'Your login may not queue COM cancels (supervisor or office roles only).' : data.error) })
      return
    }
    const sk = data.skipped || []
    setMsg({ t: 'ok', s: `🚫 ${data.queued} cancel${data.queued === 1 ? '' : 's'} queued for COM.${sk.length ? ` ${sk.length} skipped: ${sk.map(x => `${x.case} (${x.why})`).join(', ')}.` : ''}`, link: data.queued > 0 })
    setTick(t => t + 1)
  }

  async function exportXlsx() {
    const XLSX = await import('xlsx')
    const data = tab === 'cancel'
      ? cancelList.map(r => ({
          Warehouse: r.warehouse, Asset: r.asset, Barcode: r.bar_code, 'Local code': r.local_code, Model: r.product_base, 'Asset status (COM)': r.asset_status,
          'Previous repair (solved)': r.first_case, 'Previous solved': fmt(r.first_closed),
          'Open duplicate': r.case_number, 'Duplicate created': fmt(r.case_created), 'Duplicate status': r.case_status,
          'Days after previous was solved': r.days_after_closure, 'COM cancel': r.queued_status ? CANCEL_STEP[r.queued_status]?.[1] || r.queued_status : '',
        }))
      : tab === 'repeat'
      ? repeatList.map(r => ({
          Warehouse: r.warehouse, Asset: r.asset, Barcode: r.bar_code, 'Local code': r.local_code, Model: r.product_base, 'Asset status (COM)': r.asset_status,
          'First repair': r.first_case, 'First created': fmt(r.first_created), 'First solved': fmt(r.first_closed),
          'Follow-on repair': r.second_case, 'Follow-on created': fmt(r.second_created), 'Follow-on status': r.second_status, 'Follow-on closed': fmt(r.second_closed),
          'Days after first was solved': r.days_after_closure, 'Repeat repairs on this asset in period': r.repairs_in_period,
        }))
      : dupList.flatMap(r => (r.cases || []).map(c => ({
          Asset: r.asset, Barcode: r.bar_code, 'Local code': r.local_code, Model: r.product_base, 'COM has it at': r.asset_now, 'Open cases on asset': r.open_cases,
          Source: c.source, 'Case no.': c.case_number, 'Case type': c.case_type, Status: c.status, Created: fmt(c.created_on), Store: c.point_of_sale,
        })))
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), tab === 'cancel' ? 'Open duplicate workshop' : tab === 'repeat' ? 'Repeat workshop repairs' : 'Two open cases')
    XLSX.writeFile(wb, `CoolerCo_${tab === 'cancel' ? 'Open_duplicate_workshop_cases' : tab === 'repeat' ? 'Repeat_workshop_repairs_since_' + since : 'Two_open_cases_per_asset'}_${wh || 'ALL'}.xlsx`)
  }

  return (
    <>
      <Topbar title="Case flags" sub="Open duplicate workshop cases · repeat workshop repairs · two open cases on one asset"
        actions={<button className="btn btn-ghost btn-sm" disabled={!repeat || !dup || !cancel} onClick={() => setTick(n => n + 1)}>↻ Refresh</button>} />
      <div className="page-content">
        <div className="filters" style={{ flexWrap: 'wrap', gap: 8 }}>
          {tab === 'repeat' && (
            <label className="text3" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>Follow-on repair created since
              <input type="date" className="field-ctrl" style={{ width: 'auto' }} value={since} onChange={e => e.target.value && setSince(e.target.value)} /></label>
          )}
          <select className="field-ctrl" style={{ width: 'auto' }} value={wh} onChange={e => setWh(e.target.value)} aria-label="Warehouse">
            <option value="">🏢 All warehouses</option>
            {Object.entries(WH_NAMES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
          </select>
          <div className="search-wrap" style={{ flex: 1, minWidth: 180 }}><span className="ico">🔍</span>
            <input placeholder="Asset, barcode, local code, case no., store…" value={q} onChange={e => { setQ(e.target.value); setShown(PAGE) }} /></div>
        </div>
        {err && <div className="form-msg err">{err}</div>}
        {msg && <div className={`form-msg ${msg.t}`}>{msg.s} {msg.link && <Link to="/com-updates">⬆ Open COM uploads → Workshop</Link>}</div>}

        <div className="stats-row">
          {TABS.map(t => {
            const rows = t.key === 'cancel' ? cancel : t.key === 'repeat' ? repeat : dup
            return (
              <button key={t.key} type="button" className={`stat-card c-${t.color}`} aria-pressed={tab === t.key}
                style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', outline: tab === t.key ? '2px solid var(--accent)' : 'none' }}
                onClick={() => { setParams({ tab: t.key }); setShown(PAGE) }}>
                <div className="stat-label">{t.icon} {t.label}</div>
                <div className="stat-value">{t.key === 'cancel' && cancelMissing ? '—' : rows ? num(rows.length) : '…'}</div>
                <div className="stat-sub">{t.key === 'cancel' && cancel && !cancelMissing ? `${num(toCancel)} still to cancel · ` : ''}{t.key === 'repeat' && repeat ? `${num(assetsRepeated)} ${assetsRepeated === 1 ? "asset" : "assets"} · ` : ''}{t.help}</div>
              </button>
            )
          })}
        </div>

        <div className="card">
          <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
            <span className="card-title">{TABS.find(t => t.key === tab).icon} {TABS.find(t => t.key === tab).label}</span>
            <span className="card-count">{num(list.length)}</span>
            {tab === 'cancel' && !cancelMissing && (
              <button className="btn btn-danger btn-sm" style={{ marginLeft: 'auto' }} disabled={!sel.length || busy} onClick={queueCancel}
                title="Queues CANCELATION REQUESTED BY USER for COM; the file comes from COM uploads → Workshop">{busy ? '…' : `🚫 Queue COM cancel (${num(sel.length)})`}</button>
            )}
            <button className="btn btn-ghost btn-sm" style={{ marginLeft: tab === 'cancel' && !cancelMissing ? 0 : 'auto' }} disabled={!list.length} onClick={exportXlsx}>⬇ Excel ({num(list.length)})</button>
          </div>
          {tab === 'cancel' && cancelMissing ? <div className="form-msg warn" style={{ margin: 10 }}>This tab needs database script 090 — not applied on this database yet. The other tabs still work.</div>
          : loading ? <div className="load-state"><span className="spinner" /> Checking cases…</div> : !list.length ? (
            <div className="empty-state"><div className="empty-ico">🎉</div><div>Nothing flagged{s ? ' for this search' : ''}.</div></div>
          ) : tab === 'cancel' ? (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr>
                  <th><input type="checkbox" aria-label="Tick all" disabled={!pickable.length} checked={pickable.length > 0 && pickable.every(n => sel.includes(n))}
                    onChange={e => setSel(e.target.checked ? pickable : [])} /></th>
                  <th>Asset</th><th>Previous repair (solved)</th><th>Open duplicate</th><th>Gap</th><th>Warehouse</th></tr></thead>
                <tbody>{cancelList.slice(0, shown).map(r => (
                  <tr key={r.case_number}>
                    <td><input type="checkbox" aria-label={`Tick ${r.case_number}`} disabled={!!r.queued_status} checked={sel.includes(r.case_number)} onChange={() => toggle(r.case_number)} /></td>
                    <td style={{ fontSize: 11 }}><Link className="mono" to={`/assets?q=${encodeURIComponent(r.bar_code || r.asset)}`}>{r.bar_code || r.asset}</Link>
                      <div className="text3" style={{ fontSize: 10 }}>{r.product_base}{r.asset_status ? ` · ${r.asset_status}` : ''}</div></td>
                    <td style={{ fontSize: 11 }}><CaseLink onOpen={setPop} no={r.first_case} /><div className="text3" style={{ fontSize: 10 }}>solved {fmt(r.first_closed)}</div></td>
                    <td style={{ fontSize: 11 }}><CaseLink onOpen={setPop} no={r.case_number} /><div className="text3" style={{ fontSize: 10 }}>created {fmt(r.case_created)}</div>
                      <span className={`tag tag-${statusColor(r.case_status)}`}>{r.case_status}</span>{' '}
                      {r.queued_status && <span className={`tag tag-${CANCEL_STEP[r.queued_status]?.[0] || 'neutral'}`}>{CANCEL_STEP[r.queued_status]?.[1] || r.queued_status}</span>}</td>
                    <td>{r.days_after_closure != null ? <span className={`tag tag-${r.days_after_closure <= 7 ? 'red' : r.days_after_closure <= 30 ? 'orange' : 'neutral'}`}>{num(r.days_after_closure)} d</span> : '—'}</td>
                    <td className="text2">{(r.warehouse || '—').replace(/^RTMA /, '')}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          ) : tab === 'repeat' ? (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>Asset</th><th>First repair (solved)</th><th>Follow-on repair</th><th>Gap</th><th>Warehouse</th></tr></thead>
                <tbody>{repeatList.slice(0, shown).map(r => (
                  <tr key={r.second_case}>
                    <td style={{ fontSize: 11 }}><Link className="mono" to={`/assets?q=${encodeURIComponent(r.bar_code || r.asset)}`}>{r.bar_code || r.asset}</Link>
                      <div className="text3" style={{ fontSize: 10 }}>{r.product_base}</div>
                      {r.repairs_in_period > 1 && <span className="tag tag-red">🔁 {r.repairs_in_period}× in period</span>}</td>
                    <td style={{ fontSize: 11 }}><CaseLink onOpen={setPop} no={r.first_case} /><div className="text3" style={{ fontSize: 10 }}>solved {fmt(r.first_closed)}</div></td>
                    <td style={{ fontSize: 11 }}><CaseLink onOpen={setPop} no={r.second_case} /><div className="text3" style={{ fontSize: 10 }}>created {fmt(r.second_created)}</div>
                      <span className={`tag tag-${statusColor(r.second_status)}`}>{r.second_status}</span></td>
                    <td>{r.days_after_closure != null ? <span className={`tag tag-${r.days_after_closure <= 7 ? 'red' : r.days_after_closure <= 30 ? 'orange' : 'neutral'}`}>{num(r.days_after_closure)} d</span> : '—'}</td>
                    <td className="text2">{(r.warehouse || '—').replace(/^RTMA /, '')}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>Asset</th><th>Open cases</th><th>COM has it at</th></tr></thead>
                <tbody>{dupList.slice(0, shown).map(r => (
                  <tr key={r.asset}>
                    <td style={{ fontSize: 11 }}><Link className="mono" to={`/assets?q=${encodeURIComponent(r.bar_code || r.asset)}`}>{r.bar_code || r.asset}</Link>
                      <div className="text3" style={{ fontSize: 10 }}>{r.product_base}</div>
                      <span className="tag tag-red">{r.open_cases} open cases</span> {r.has_coolerco && <span className="tag tag-blue">incl. CoolerCo</span>}</td>
                    <td style={{ fontSize: 11 }}>{(r.cases || []).map(c => (
                      <div key={c.case_number} style={{ marginBottom: 4 }}>
                        <CaseLink onOpen={setPop} no={c.case_number} /> <span className="text3" style={{ fontSize: 10 }}>{c.source}</span>
                        <div className="text3" style={{ fontSize: 10 }}>{CASE_TYPE_ICON[c.case_type] || '•'} {c.case_type} · <span className={`tag tag-${statusColor(c.status)}`}>{c.status}</span> · {fmt(c.created_on)}</div>
                        {c.point_of_sale && <div className="text3 trunc" style={{ fontSize: 10, maxWidth: 260 }} title={c.point_of_sale}>{c.point_of_sale}</div>}
                      </div>))}</td>
                    <td style={{ fontSize: 11 }}>{r.asset_now || '—'}<div className="text3" style={{ fontSize: 10 }}>{r.asset_status}</div></td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
          {list.length > shown && <div style={{ padding: 10, textAlign: 'center' }}><button className="btn btn-ghost btn-sm" onClick={() => setShown(n => n + PAGE * 3)}>Show more ({num(list.length - shown)} left)</button></div>}
        </div>
        <div className="text3" style={{ fontSize: 10.5, marginTop: 8 }}>
          Asset on a case = Asset Repaired / Removed / Delivered (Mapped Asset only when none of those is filled). &ldquo;In between&rdquo; = any case on that asset, COM or CoolerCo, created after the first repair and before the follow-on.
          Open = Open, In Progress, Waiting, In Service, On Hold (the duplicate tab: any status except Solved, Not Solved, Canceled; no date limit).
          A queued cancel goes to COM in the Workshop file on COM uploads, with the warehouse COM user; after the cancel, check the cooler status in COM (Ready to Work). Click a case number to open it in COM (COM cases are cancelled there) or to cancel a CoolerCo case.
        </div>
      </div>
      <CasePop no={pop} onClose={() => setPop(null)} onChanged={() => setTick(t => t + 1)} />
    </>
  )
}
