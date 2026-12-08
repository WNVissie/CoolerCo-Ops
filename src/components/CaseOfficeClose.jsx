import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'

// ✅ Close a case from the office — when the driver's phone is down, broken or out of data.
// Demo / Tiger cases: script 058 (CoolerCo closes the case). COM (Magnum) cases + COM UAT copies: script 072 —
// CoolerCo never changes COM: the close puts the COM notification on the COM upload queue (opts.com).
// Same outcomes as the job card: Completed (or Partly done where the client has it) or a not-done reason.
// What each choice does comes from the case rules (status, follow-up case, cooler moves) — shown on the button.
// workshop repairs: the technician closes on the phone, the office closes for them (Wanda 8 Dec)
const WHY_WORKSHOP = ['Technician mobile issues', 'Technician forgot to close', 'Other']
const WHY = ['Driver phone broken / lost', 'Driver out of data / no signal', 'Driver confirmed by phone', 'Store confirmed by phone', 'Driver forgot to close', 'Field app problem']
const ERR = {
  not_allowed: 'Your user may not close cases (warehouse or office role needed).', why_required: 'Say why the office closes it.',
  delivered_required: 'Which cooler was delivered? Type or scan its number.', removed_required: 'Which cooler was collected?',
  removed_not_found: 'That collected cooler is not in this client\'s register.', note_required: 'This reason needs a note.',
  already_closed: 'This case is already closed.', not_approved: 'The case is still waiting for approval.', future_time: 'The time is in the future.',
  needs_supervisor: 'This outcome needs a supervisor (manager / supervisor) to close.', bad_result: 'Choose an outcome.',
  on_desk: 'This case is waiting on the Action Required desk — choose reschedule or cancel there.',
  asset_not_found: 'No cooler with that number for this client.', other_warehouse: 'That cooler is in another warehouse.',
  not_ready: 'That cooler is not Ready to Work.', picked_elsewhere: 'That cooler is picked for another case.', refused: 'Not allowed for this case type.',
  already_sent: 'This COM notification is already on the COM upload queue.', repair_required: 'Say what was repaired (COM needs a repair line first).',
  skipped: 'Nothing to send for this case.',
}
const effect = o => o.sent ? `${o.status} · already queued` : o.status ? `→ ${o.status}${o.follow_up ? ` + new ${o.follow_up}` : ''}` : '→ stays open (carried over)'
const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16) }

export default function CaseOfficeClose({ opts, onDone, onCancel }) {
  const [res, setRes] = useState(null)
  const [why, setWhy] = useState('')
  const [note, setNote] = useState('')
  const [deliv, setDeliv] = useState('')
  const [rem, setRem] = useState(opts.asset_removed || '')
  const [at, setAt] = useState(localNow)
  const [repair, setRepair] = useState('')
  const [busy, setBusy] = useState(false)
  // fault / repairs / spares for repair cases (script 081 lists: coolerco_job_codes + SmartSpares spare_items)
  const isRepairCase = /repair|decal/i.test(opts.case_type || '')
  const [codes, setCodes] = useState([])
  const [spareList, setSpareList] = useState([])
  const [fault, setFault] = useState('')
  const [repairSel, setRepairSel] = useState([])
  const [spares, setSpares] = useState([])
  useEffect(() => {
    if (!isRepairCase) return
    supabase.from('coolerco_job_codes').select('client_code,kind,code,name,com_repair_name').eq('active', true).order('sort_order').then(({ data }) => setCodes(data || []))
    supabase.from('spare_items').select('id,item_code,description,unit_of_measure').eq('is_active', true).order('description').then(({ data }) => setSpareList(data || []))
  }, [isRepairCase])
  const client = opts.com ? 'MAGNUM' : opts.client_code
  const mine = c => (client ? c.client_code === client : c.client_code !== 'MAGNUM')
  const faults = codes.filter(c => mine(c) && c.kind === 'fault')
  const repairCodes = codes.filter(c => mine(c) && c.kind === 'repair')
  const chosenRepairs = repairSel.map(k => repairCodes.find(c => c.code === k)).filter(Boolean)
  const faultRow = faults.find(f => f.code === fault)
  const spareText = spares.filter(x => x.name).map(x => `${Number(x.qty) || 1}x ${x.name}`).join(', ')
  const [err, setErr] = useState(null)
  const done = opts.outcomes.filter(o => o.kind === 'done'), notDone = opts.outcomes.filter(o => o.kind === 'not_done')
  const chosen = opts.outcomes.find(o => o.key === res)
  const showDeliv = chosen?.kind === 'done' && opts.needs_delivered && res !== 'collected_only'
  const needDeliv = showDeliv && !opts.asset_delivered
  const needRem = (res === 'completed' || res === 'collected_only') && opts.needs_removed
  const needRepair = opts.com && res === 'completed' && opts.needs_repair
  const showWork = isRepairCase && chosen?.kind === 'done'
  const useLists = showWork && repairCodes.length > 0   // without script 081 the free-text box stays

  async function save() {
    if (useLists && needRepair && !chosenRepairs.some(r => r.com_repair_name)) return setErr('Choose at least one repair that is linked to COM.')
    setBusy(true); setErr(null)
    const workText = showWork ? [faultRow && `Fault: ${faultRow.name}`, chosenRepairs.length && `Repairs: ${chosenRepairs.map(r => r.name).join('; ')}`, spareText && `Spares: ${spareText}`].filter(Boolean).join(' - ') : ''
    const fullNote = [note.trim(), workText].filter(Boolean).join(' | ') || null
    // COM: the Case Repair lines go on the queue first (COM needs them before SERVICE COMPLETE)
    if (opts.com && useLists && res === 'completed') {
      for (const r of chosenRepairs.filter(x => x.com_repair_name)) {
        const { error } = await supabase.rpc('coolerco_com_repair_save', { p_id: null, p_case: opts.case, p: {
          repair_name: r.com_repair_name, repair_code: r.code, fault_code: faultRow?.code || null, fault_name: faultRow?.name || null,
          notes: [r.name, spareText && `Spares: ${spareText}`].filter(Boolean).join(' - ') } })
        if (error) { setBusy(false); return setErr(error.message) }
      }
    }
    const args = {
      p_case: opts.case, p_result: res, p_why: why, p_note: fullNote,
      p_delivered: needDeliv ? deliv.trim() || null : null, p_removed: needRem && rem.trim() !== (opts.asset_removed || '') ? rem.trim() || null : null,
      p_at: at ? new Date(at).toISOString() : null,
    }
    const { data, error } = opts.com
      ? await supabase.rpc('coolerco_com_office_close', { ...args, p_repair: needRepair && !useLists ? repair.trim() || null : null })
      : await supabase.rpc('coolerco_case_office_close', args)
    setBusy(false)
    if (error) return setErr(error.message)
    if (data?.error) return setErr(`${data.asset ? data.asset + ': ' : ''}${ERR[data.error] || data.error}${data.status ? ` (${data.status})` : ''}`)
    if (opts.com) return onDone(`✅ ${opts.com_case}: ${data.notification} is on the COM upload queue (COM user ${data.com_user || 'warehouse default'})${data.delivered ? ` · delivered ${data.delivered}` : ''}${data.removed ? ` · collected ${data.removed}` : ''}. Build it under COM updates → ⬆ COM uploads (it waits for any earlier step first).`)
    const fu = [data?.engine?.follow_up, data?.missing_half].filter(Boolean)
    onDone(`✅ ${opts.case} → ${data.status}${fu.length ? ` · follow-up case ${fu.join(' + ')} made` : ''}${data?.engine?.movements ? ` · ${data.engine.movements} cooler move(s) saved` : ''}${data.status === 'Action Required' ? ' · now on the 🧭 Action Required desk' : ''}.`)
  }

  return (
    <div className="req-box" style={{ marginTop: 6 }}>
      <div className="lbl">✅ Close {opts.case} from the office</div>
      <div className="text3" style={{ fontSize: 10.5, marginBottom: 6 }}>Same outcomes and rules as the driver&rsquo;s job card. Logged with your name.{opts.com && <> 🟦 COM case <b>{opts.com_case}</b>: CoolerCo does not change COM — your choice puts the COM notification on the COM upload queue.</>}</div>
      {opts.com && opts.com_lines?.length > 0 && (
        <div className="text3" style={{ fontSize: 10.5, marginBottom: 6 }}>Already on the COM queue: {opts.com_lines.map(l => `${l.notification} (${l.status})`).join(' · ')}</div>
      )}
      <div style={{ fontSize: 11, fontWeight: 600, margin: '4px 0' }}>Done</div>
      <div className="chip-row">
        {done.map(o => <button type="button" key={o.key} disabled={o.sent} className={`chip-opt${res === o.key ? ' on' : ''}`} onClick={() => setRes(o.key)} title={effect(o)}>✅ {o.label} <span className="text3">{effect(o)}</span></button>)}
      </div>
      <div style={{ fontSize: 11, fontWeight: 600, margin: '6px 0 4px' }}>Not done</div>
      <div className="chip-row">
        {notDone.map(o => <button type="button" key={o.key} disabled={o.sent} className={`chip-opt${res === o.key ? ' on' : ''}`} onClick={() => setRes(o.key)} title={effect(o)}>{o.alert ? '🚨 ' : ''}{o.label} <span className="text3">{effect(o)}</span></button>)}
      </div>
      {chosen?.alert && <div className="text3" style={{ fontSize: 10.5, marginTop: 4 }}>🚨 The region gets an alert to {chosen.alert === 'location' ? 'check and fix the store location' : 'check the customer contact details'} and to request the reschedule.</div>}
      {chosen?.needs_approval && <div className="text3" style={{ fontSize: 10.5 }}>🧑‍✈️ Needs a supervisor / manager.</div>}
      {chosen && <>
        {showDeliv && (opts.asset_delivered
          ? <div style={{ fontSize: 11, marginTop: 6 }}>📦 Delivered cooler: <b className="mono">{opts.asset_delivered}</b> (picked)</div>
          : <input className="field-ctrl" style={{ width: '100%', marginTop: 6 }} value={deliv} onChange={e => setDeliv(e.target.value)} placeholder={`📦 Delivered cooler no. (asked: ${opts.requested_model || 'any model'})`} />)}
        {needRepair && !useLists && <input className="field-ctrl" style={{ width: '100%', marginTop: 6 }} value={repair} onChange={e => setRepair(e.target.value)} placeholder="🛠 What was repaired? (COM repair name, e.g. Replaced thermostat)" />}
        {useLists && (
          <div style={{ marginTop: 6 }}>
            <div style={{ fontSize: 11, fontWeight: 600, margin: '4px 0' }}>Fault found</div>
            <select className="field-ctrl" style={{ width: '100%' }} value={fault} onChange={e => setFault(e.target.value)}>
              <option value="">— choose the fault —</option>
              {faults.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <div style={{ fontSize: 11, fontWeight: 600, margin: '8px 0 4px' }}>🛠 Repairs done{needRepair ? ' (at least one — COM needs it before SERVICE COMPLETE)' : ''}</div>
            {chosenRepairs.map(r => (
              <div key={r.code} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 4 }}>
                <span style={{ flex: 1 }}>🔧 {r.name}{opts.com && !r.com_repair_name && <span className="text3" style={{ fontSize: 10.5 }}> · not linked to COM, not sent</span>}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRepairSel(s => s.filter(c => c !== r.code))}>✕</button>
              </div>
            ))}
            <select className="field-ctrl" style={{ width: '100%' }} value="" onChange={e => e.target.value && setRepairSel(s => s.includes(e.target.value) ? s : [...s, e.target.value])}>
              <option value="">＋ Add a repair…</option>
              {repairCodes.filter(c => !repairSel.includes(c.code)).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <div style={{ fontSize: 11, fontWeight: 600, margin: '8px 0 4px' }}>Spares used</div>
            {spares.map((x, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                <select className="field-ctrl" style={{ flex: 1 }} value={x.id || ''} onChange={e => { const it = spareList.find(y => y.id === e.target.value); setSpares(s => s.map((y, j) => j === i ? { ...y, id: it?.id || null, name: it?.description || '' } : y)) }}>
                  <option value="">— choose a spare —</option>
                  {spareList.map(it => <option key={it.id} value={it.id}>{it.description}{it.unit_of_measure ? ` (${it.unit_of_measure})` : ''}</option>)}
                </select>
                <input className="field-ctrl" style={{ width: 60 }} inputMode="numeric" value={x.qty} onChange={e => setSpares(s => s.map((y, j) => j === i ? { ...y, qty: e.target.value } : y))} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSpares(s => s.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSpares(s => [...s, { id: null, name: '', qty: 1 }])}>＋ Add spare</button>
            <div className="text3" style={{ fontSize: 10.5, marginTop: 4 }}>The fault stays in CoolerCo (not sent to COM). Spares are saved in the case note.</div>
          </div>
        )}
        {needRem && <input className="field-ctrl" style={{ width: '100%', marginTop: 6 }} value={rem} onChange={e => setRem(e.target.value.toUpperCase())} placeholder="↩️ Collected cooler no." />}
        <div style={{ fontSize: 11, fontWeight: 600, margin: '8px 0 4px' }}>Why is the office closing it?</div>
        <div className="chip-row">
          {(/^(repair at workshop|decal @wh)$/i.test(opts.case_type || '') ? WHY_WORKSHOP : WHY).map(w => <button type="button" key={w} className={`chip-opt${why === w ? ' on' : ''}`} onClick={() => setWhy(w)}>{w}</button>)}
        </div>
        <input className="field-ctrl" style={{ width: '100%', marginTop: 4 }} value={why} onChange={e => setWhy(e.target.value)} placeholder="Why (required)" />
        <textarea className="field-ctrl" rows={2} style={{ width: '100%', marginTop: 6 }} value={note} onChange={e => setNote(e.target.value)} placeholder={chosen.needs_note ? 'Note (required for this reason)' : 'Note (optional)'} />
        <label style={{ fontSize: 11, display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>When was it done?
          <input type="datetime-local" className="field-ctrl" style={{ width: 'auto' }} value={at} max={localNow()} onChange={e => setAt(e.target.value)} />
        </label>
      </>}
      {err && <div className="form-msg error" style={{ marginTop: 6 }}>{err}</div>}
      <div className="modal-btns" style={{ marginTop: 6 }}>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onCancel}>Back</button>
        <button className="btn btn-primary btn-sm" disabled={busy || !res || !why.trim()} onClick={save}>{busy ? 'Saving…' : '✅ Save outcome'}</button>
      </div>
    </div>
  )
}
