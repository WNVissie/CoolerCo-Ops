import { useState, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { cachedQuery } from '../lib/offline'
import { compressImage } from '../lib/photos'
import CameraScan, { codeCandidates } from '../components/CameraScan'
import { saveJobCard, SERVICE_RESULTS, lookupAsset, jobCard032Ready } from './fieldStops'
import { savedCheck, plannedAssets } from './StopAssets'

// Job card for one stop — same fields and rules as RouteIQ's trip-sheet job card:
//   Service result (5 choices) · notes · repair work + spares (repair cases) · customer name · 2 photos ·
//   signature, or the reason the customer would not sign.
//   Successful service: two photos + signature (or refusal reason). Unsuccessful: a note.
// Plus the assets of the case (to deliver / to remove / repaired) with their details from the asset register,
// and the swap check (delivered asset ≠ picked → same product family?). Works without signal (queued on the phone).
const ROLE = {
  delivered: { done: 'Asset delivered', todo: 'Asset to deliver', icon: '📦' },
  removed: { done: 'Asset removed', todo: 'Asset to remove', icon: '↩️' },
  repaired: { done: 'Asset repaired', todo: 'Asset to repair', icon: '🛠' },
}
const cleanBase = b => String(b || '').replace(/^\s*[\w-]+\s*-\s*/, '')
const where = a => (a?.asset_location === 'Location' ? 'At a store' : (a?.assign_account || a?.asset_location || '').split(/\r?\n/)[0])

// kept for older callers
export const findAsset = async code => (await lookupAsset(code)).asset

// workshop = true: a workshop repair (script 083) - no stop, no customer / signature; closure reasons come from the
// case rules of its case type (outcomes: [{ key, kind, label }]) instead of the POS service results.
export default function FieldJobCard({ stop, driver, mode, prep, kase, contact, assets, onDone, onCancel, workshop = false, outcomes = null, level }) {
  const planned = plannedAssets(stop, prep, kase, assets || {})
  const isRepair = /repair|decal/i.test(stop.case_type || '')
  const results = workshop && outcomes
    ? outcomes.map(o => ({ code: o.kind === 'done' ? 'service_completed' : o.key, label: o.label, icon: o.kind === 'done' ? '✅' : '⚠️', reason: o.key, ws: true }))
    : SERVICE_RESULTS.filter(r => !r.repairOnly || isRepair)
  const [result, setResult] = useState(mode === 'not_completed' ? '' : 'service_completed')
  const [notes, setNotes] = useState('')
  const [repairWork, setRepairWork] = useState('')
  const [spares, setSpares] = useState([]) // { id, code, name, qty } - id/code from the SmartSpares list, or typed name
  const [fault, setFault] = useState('')
  const [repairSel, setRepairSel] = useState([]) // chosen repair codes
  const [jobCodes, setJobCodes] = useState([])  // script 081: fault + repair codes for this client
  const [spareList, setSpareList] = useState([]) // SmartSpares spare_items
  const [codes, setCodes] = useState(() => Object.fromEntries(planned.map(a => [a.role, a.code || a.name || ''])))
  // Wanda 7 Dec: a scan / typed code is CHECKED against the planned cooler; it never replaces the planned cooler by itself.
  //   scan[role]  = last code scanned or typed (shown green or red)
  //   codes[role] = the cooler that is saved on the job card (the planned one, unless the driver taps "Use this cooler instead")
  const [scan, setScan] = useState(() => Object.fromEntries(planned.map(a => [a.role, savedCheck(stop.id, a.role)?.code || ''])))
  const [entry, setEntry] = useState({})
  const [info, setInfo] = useState({}) // role → { [code]: { asset, source, error, loading } }
  const [cam, setCam] = useState(null)
  const [name, setName] = useState(contact?.customer_contact_name || '')
  const [phone, setPhone] = useState(contact?.mobile_phone || contact?.business_phone || '')
  const [other, setOther] = useState(false)
  const [photos, setPhotos] = useState([])
  const [sig, setSig] = useState(null)
  const [noSign, setNoSign] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [families, setFamilies] = useState({})
  const [v032, setV032] = useState(false)

  useEffect(() => {
    jobCard032Ready().then(setV032)
    if (isRepair) {
      cachedQuery('job_codes', () => supabase.from('coolerco_job_codes').select('client_code,kind,code,name,com_repair_name,sort_order').eq('active', true).order('sort_order'))
        .then(setJobCodes)
      cachedQuery('spare_items', () => supabase.from('spare_items').select('id,item_code,description,unit_of_measure').eq('is_active', true).order('description'))
        .then(setSpareList)
    }
    cachedQuery('base_family', () => supabase.from('coolerco_product_base_family').select('product_base,family_id'))
      .then(rows => setFamilies(Object.fromEntries(rows.map(r => [r.product_base, r.family_id]))))
  }, [])

  // asset details for every code on the card (kept per code, so a slow older lookup can't overwrite a newer one)
  useEffect(() => {
    const t = setTimeout(() => {
      for (const [r, c0] of [...Object.entries(codes), ...Object.entries(scan)]) {
        const c = c0?.trim()
        if (!c || c in (info[r] || {})) continue
        setInfo(i => ({ ...i, [r]: { ...(i[r] || {}), [c]: { loading: true } } }))
        lookupAsset(c).then(res => setInfo(i => ({ ...i, [r]: { ...(i[r] || {}), [c]: res } })))
          .catch(e => setInfo(i => ({ ...i, [r]: { ...(i[r] || {}), [c]: { asset: null, error: e.message } } })))
      }
    }, 300)
    return () => clearTimeout(t)
  }, [codes, scan]) // eslint-disable-line react-hooks/exhaustive-deps
  const found = r => { const c = codes[r]?.trim(); return c && info[r]?.[c] ? info[r][c] : null }
  const foundScan = r => { const c = scan[r]?.trim(); return c && info[r]?.[c] ? info[r][c] : null }
  const plannedOf = r => planned.find(a => a.role === r)
  const hasPlan = a => !!(a && (a.code || a.name || a.sap))
  const doScan = (role, raw) => {
    const v = String(raw || '').trim(); if (!v) return
    setScan(x => ({ ...x, [role]: v })); setEntry(x => ({ ...x, [role]: '' }))
    if (!hasPlan(plannedOf(role))) setCodes(c => ({ ...c, [role]: v })) // nothing planned: the scan is the cooler
  }
  // Wanda 7 Dec: scanning the cooler at the store must confirm at once - green when it is the planned cooler,
  // red + buzz when it is not. Matches on barcode, AST no, SAP no or local code.
  const matchOf = a => {
    const c = scan[a.role]?.trim(); if (!c || !hasPlan(a)) return null
    if (codes[a.role]?.trim() === c && codes[a.role]?.trim() !== a.code) return 'used' // driver chose this cooler instead
    const f = foundScan(a.role); if (!f || f.loading) return null
    const x = f?.asset || {}
    const have = new Set([c, x.bar_code, x.name, x.sap_number, x.local_code].filter(Boolean).map(v => String(v).toUpperCase()))
    return [a.code, a.name, a.sap, a.local].filter(Boolean).some(w => have.has(String(w).toUpperCase())) ? 'ok' : 'bad'
  }
  const matchKey = planned.map(a => `${a.role}:${scan[a.role]?.trim() || ''}:${matchOf(a) || ''}`).join('|')
  const lastBuzz = useRef('')
  useEffect(() => {
    for (const a of planned) {
      const m = matchOf(a), k = `${a.role}:${scan[a.role]?.trim()}:${m}`
      if (m && m !== 'used' && !lastBuzz.current.includes(k)) { try { navigator.vibrate?.(m === 'bad' ? [200, 80, 200, 80, 300] : 60) } catch { /* none */ } }
    }
    lastBuzz.current = matchKey
  }, [matchKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const ok = result === 'service_completed'
  const pDel = planned.find(a => a.role === 'delivered')
  const delivered = codes.delivered?.trim()
  const delAsset = found('delivered')?.asset
  const swapped = !!pDel?.code && !!delivered && delivered !== pDel.code && delAsset?.bar_code !== pDel.code
  const famA = families[delAsset?.product_base], famB = families[pDel?.base]
  const familyOk = swapped ? (famA && famB ? famA === famB : null) : null
  // 🔁 088: no pick at "Load and store" / "Store only" -> the store scan is the pick; check the family against the asked model
  const openFlow = !pDel?.code && !!delivered && (level === 'load_store' || level === 'store_only')
  const openOk = openFlow && famA && famB ? famA === famB : null

  const addPhoto = async e => {
    const files = [...(e.target.files || [])].slice(0, 3 - photos.length)
    const out = []
    for (const f of files) out.push(await compressImage(f))
    setPhotos(p => [...p, ...out.filter(Boolean)].slice(0, 3)); e.target.value = ''
  }

  // codes for this case's client (COM cases = MAGNUM); empty list = old free-text screen (no script 081 yet)
  const client = kase?.client_code || 'MAGNUM'
  const faults = jobCodes.filter(c => c.client_code === client && c.kind === 'fault')
  const repairCodes = jobCodes.filter(c => c.client_code === client && c.kind === 'repair')
  const hasCodes = repairCodes.length > 0
  const chosenRepairs = repairSel.map(code => repairCodes.find(c => c.code === code)).filter(Boolean)

  const save = async () => {
    setErr(null)
    if (!result) return setErr('Choose the service result.')
    if (!ok && !notes.trim()) return setErr('Add a note: why could the work not be done?')
    if (ok && pDel && !delivered) return setErr('Scan or type the asset you delivered.')
    if (ok && openOk === false) return setErr('This cooler is not the model the case asks for. Scan the right cooler before you save.')
    if (ok && isRepair && hasCodes && !chosenRepairs.length) return setErr('Choose at least one repair done.')
    if (ok && isRepair && !hasCodes && !repairWork.trim()) return setErr('Describe the repair work done.')
    if (ok && photos.length < 2) return setErr('Successful service needs two photos.')
    if (ok && !workshop && !sig && !noSign.trim()) return setErr('Get the customer to sign, or type why they would not sign.')
    setBusy(true)
    try {
      const rs = results.find(r => r.code === result) || SERVICE_RESULTS.find(r => r.code === result)
      const reasonCode = ok ? null : rs.ws ? rs.reason : v032 ? rs.reason : (rs.old || rs.reason)
      const sp = spares.filter(x => x.name.trim()).map(x => ({ ...(x.id ? { spare_item_id: x.id, item_code: x.code } : {}), name: x.name.trim(), qty: Number(x.qty) || 1 }))
      const f = faults.find(x => x.code === fault)
      const repairText = [chosenRepairs.map(r => r.name).join('; '), repairWork.trim()].filter(Boolean).join(' - ')
      const codeCols = isRepair && hasCodes ? {
        fault_code: f?.code || null, fault_name: f?.name || null,
        repairs: chosenRepairs.map(r => ({ code: r.code, name: r.name, com_repair_name: r.com_repair_name || null })),
      } : {}
      const extra = v032
        ? { service_result: result, repair_details: repairText || null, spares: sp, customer_name: name.trim() || null, signature_refusal_reason: sig ? null : noSign.trim() || null, ...codeCols }
        : {}
      // without script 032: keep everything readable in the work-done text
      const workText = v032 ? notes.trim()
        : [notes.trim(), f && `Fault: ${f.name}`, repairText && `Repair: ${repairText}`, sp.length && `Spares: ${sp.map(x => `${x.qty}× ${x.name}`).join(', ')}`, !sig && noSign.trim() && `Did not sign: ${noSign.trim()}`].filter(Boolean).join(' · ')
      await saveJobCard(stop, driver, {
        outcome: ok ? 'completed' : 'not_completed', reason_code: reasonCode, work_done: workText || null,
        received_by_name: name.trim() || null, received_by_phone: phone.trim() || null, received_by_other: other,
        delivered_barcode: codes.delivered?.trim() || null, removed_barcode: codes.removed?.trim() || null, repaired_barcode: codes.repaired?.trim() || null,
        planned_barcode: pDel?.code || null, swapped, swap_family_ok: familyOk,
        swap_note: swapped ? `Planned ${pDel.code} (${cleanBase(pDel.base) || '?'}), delivered ${delivered} (${cleanBase(delAsset?.product_base) || '?'})` : null,
        ...extra,
      }, photos, sig)
      onDone()
    } catch (e) { setErr(e.message || String(e)); setBusy(false) }
  }

  return (
    <div className="f-sheet" role="dialog" aria-label="Job card">
      <div className="f-sheet-body">
        <div className="f-row" style={{ marginBottom: 8 }}>
          <div className="f-grow"><strong>📝 Job Card</strong><small>{stop.point_of_sale} · {stop.case_type} · {stop.case_number}</small></div>
          <button className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>✕</button>
        </div>

        {planned.map(a => {
          const R = ROLE[a.role], f = found(a.role), x = f?.asset
          const m = matchOf(a), sf = foundScan(a.role), sx = sf?.asset
          const keptPlan = hasPlan(a) && codes[a.role]?.trim() === (a.code || a.name || '')
          return (
            <div key={a.role} className={`f-jc-asset${m === 'ok' ? ' match-ok' : m === 'bad' ? ' match-bad' : ''}`}>
              <div className="field-lbl">{R.icon} {ok ? R.done : R.todo}</div>
              {hasPlan(a) && (
                <div className="f-jc-planned">
                  <small className="text3">{m === 'used' ? 'Planned (not used):' : 'Planned cooler:'}</small>
                  <b className="mono">{a.code || a.name}</b>{(a.local || a.sap) ? <> · SAP no <b className="mono">{a.local || a.sap}</b></> : null}
                  <small className="text3"> · {cleanBase(a.base) || '—'}{a.condition ? ` · ${a.condition}` : ''}{a.branding ? ` · ${a.branding}` : ''}</small>
                </div>)}
              {!hasPlan(a) && a.role === 'delivered' && <small className="f-asset-warn">⚠ Not picked in the warehouse — requested {cleanBase(a.base) || 'model unknown'}. Scan the cooler you deliver.</small>}
              <form className="f-row" style={{ gap: 6, marginTop: 4 }} onSubmit={e => { e.preventDefault(); doScan(a.role, entry[a.role]) }}>
                <input className="field-ctrl f-grow mono" placeholder={hasPlan(a) ? 'Scan or type the barcode / SAP no to check' : 'Scan or type the barcode / SAP no'}
                  value={entry[a.role] || ''} onChange={e => setEntry(x => ({ ...x, [a.role]: e.target.value }))} enterKeyHint="go" autoComplete="off" />
                <button className="btn btn-ghost btn-sm" type="submit">Check</button>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => setCam(a.role)}>📷</button>
              </form>
              {scan[a.role] && sf?.loading && <small className="text3">🔎 Checking {scan[a.role]}…</small>}
              {m === 'ok' && <div className="f-jc-match ok">✅ Correct cooler — {scan[a.role]} matches the planned one</div>}
              {m === 'bad' && <>
                <div className="f-jc-match bad">⛔ Scanned {scan[a.role]} — not the planned cooler. The planned cooler stays on the job card.</div>
                {sx ? <div className="f-jc-detail warn">
                    <b>{cleanBase(sx.product_base) || '—'}</b>
                    <span>Barcode <b className="mono">{sx.bar_code || '—'}</b> · SAP no <b className="mono">{sx.local_code || sx.sap_number || '—'}</b></span>
                    <span>{sx.condition || '—'}{sx.brand_hierarchy ? ` · ${sx.brand_hierarchy}` : ''}{sx.asset_status ? ` · ${sx.asset_status}` : ''}</span>
                    <span>📍 {where(sx) || '—'}</span>
                  </div>
                  : sf && !sf.loading && <small className="f-asset-warn">{sf.error ? `⚠ Could not look it up: ${sf.error}` : '⚠ Not found in the asset register.'}</small>}
                <div className="f-row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => setCam(a.role)}>📷 Scan again</button>
                  <button className="btn btn-ghost btn-sm" type="button" onClick={() => setCodes(c => ({ ...c, [a.role]: scan[a.role] }))}>🔁 Use this cooler instead</button>
                </div>
              </>}
              {m === 'used' && <div className="f-jc-match bad">🔁 Using {scan[a.role]} instead of the planned cooler — it will be flagged for the office.
                <button className="btn btn-ghost btn-sm" type="button" style={{ marginLeft: 6 }} onClick={() => setCodes(c => ({ ...c, [a.role]: a.code || a.name || '' }))}>↩ Keep the planned cooler</button></div>}
              {(keptPlan || !hasPlan(a)) && f && !f.loading && x && m !== 'bad' && (
                <div className="f-jc-detail">
                  <b>{cleanBase(x.product_base) || '—'}</b>
                  <span>Barcode <b className="mono">{x.bar_code || '—'}</b> · SAP no <b className="mono">{x.local_code || x.sap_number || '—'}</b></span>
                  <span>{x.condition || '—'}{x.brand_hierarchy ? ` · ${x.brand_hierarchy}` : ''}{x.asset_status ? ` · ${x.asset_status}` : ''}</span>
                  <span>📍 {where(x) || '—'}{f.source === 'phone' ? ' · from the list saved on this phone' : ''}</span>
                </div>)}
              {!hasPlan(a) && codes[a.role] && f && !f.loading && !x && <small className="f-asset-warn">{f.error ? `⚠ Could not look it up: ${f.error}` : navigator.onLine ? '⚠ Not found in the asset register — check the barcode. Kept as typed.' : '📵 No signal and not in the saved list — kept as typed.'}</small>}
            </div>
          )
        })}
        {openFlow && openOk !== null && (
          <div className={`form-msg ${openOk ? 'ok' : 'err'}`} style={{ marginTop: 8 }}>
            {openOk ? '✅ Right model family. This scan becomes the pick for the case.'
              : '⛔ Not the model the case asks for. Scan the right cooler; the job card will not save with this one.'}
          </div>
        )}
        {swapped && (
          <div className={`form-msg ${familyOk === false ? 'err' : 'warn'}`} style={{ marginTop: 8 }}>
            {familyOk === false ? '⛔ Different product family than the picked asset — only swap within the same family. Check before you leave it.'
              : familyOk ? '🔁 Not the picked asset, but the same product family. It will be flagged for the office.'
                : '🔁 Not the picked asset — family could not be checked. It will be flagged for the office.'}
          </div>
        )}

        <div className="field-lbl" style={{ marginTop: 12 }}>Service result</div>
        <div className="f-results">
          {results.map(r => (
            <button key={r.code} className={`${result === r.code ? 'on' : ''} ${r.code === 'service_completed' ? 'good' : 'bad'}`} onClick={() => setResult(r.code)}>{r.icon} {r.label}</button>
          ))}
        </div>

        <div className="field-lbl" style={{ marginTop: 10 }}>Notes{!ok ? ' *' : ''}</div>
        <textarea className="field-ctrl" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder={ok ? 'Service notes (optional)' : 'Reason the work could not be completed'} />

        {isRepair && ok && (
          <>
            <div className="field-lbl" style={{ marginTop: 10 }}>Detailed repair work *</div>
            {hasCodes && (
              <>
                <div className="field-lbl" style={{ marginTop: 4 }}>Fault found</div>
                <select className="field-ctrl" value={fault} onChange={e => setFault(e.target.value)}>
                  <option value="">— choose the fault —</option>
                  {faults.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
                <div className="field-lbl" style={{ marginTop: 10 }}>Repairs done</div>
                {chosenRepairs.map(r => (
                  <div key={r.code} className="f-row" style={{ gap: 6, marginBottom: 6, alignItems: 'center' }}>
                    <span className="f-grow" style={{ fontSize: 13 }}>🔧 {r.name}{!r.com_repair_name && <span className="text3" style={{ fontSize: 11 }}> · not linked to COM yet</span>}</span>
                    <button className="btn btn-ghost btn-sm" onClick={() => setRepairSel(s => s.filter(c => c !== r.code))}>✕</button>
                  </div>
                ))}
                <select className="field-ctrl" value="" onChange={e => e.target.value && setRepairSel(s => s.includes(e.target.value) ? s : [...s, e.target.value])}>
                  <option value="">＋ Add a repair…</option>
                  {repairCodes.filter(c => !repairSel.includes(c.code)).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </>
            )}
            <textarea className="field-ctrl" style={{ marginTop: hasCodes ? 8 : 0 }} rows={hasCodes ? 2 : 3} value={repairWork} onChange={e => setRepairWork(e.target.value)} placeholder={hasCodes ? 'Extra repair notes (optional)' : 'What was repaired / replaced'} />
            <div className="field-lbl" style={{ marginTop: 10 }}>Spares used</div>
            {spares.map((x, i) => (
              <div key={i} className="f-row" style={{ gap: 6, marginBottom: 6 }}>
                {spareList.length
                  ? <select className="field-ctrl f-grow" value={x.id || ''} onChange={e => { const it = spareList.find(y => y.id === e.target.value); setSpares(s => s.map((y, j) => j === i ? { ...y, id: it?.id || null, code: it?.item_code || null, name: it?.description || '' } : y)) }}>
                      <option value="">— choose a spare —</option>
                      {spareList.map(it => <option key={it.id} value={it.id}>{it.description}{it.unit_of_measure ? ` (${it.unit_of_measure})` : ''}</option>)}
                    </select>
                  : <input className="field-ctrl f-grow" placeholder="Spare part" value={x.name} onChange={e => setSpares(s => s.map((y, j) => j === i ? { ...y, name: e.target.value } : y))} />}
                <input className="field-ctrl" style={{ width: 64 }} inputMode="numeric" value={x.qty} onChange={e => setSpares(s => s.map((y, j) => j === i ? { ...y, qty: e.target.value } : y))} />
                <button className="btn btn-ghost btn-sm" onClick={() => setSpares(s => s.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
            <button className="btn btn-ghost btn-sm" onClick={() => setSpares(s => [...s, { name: '', qty: 1 }])}>＋ Add spare</button>
          </>
        )}

        {!workshop && <>
        <div className="field-lbl" style={{ marginTop: 10 }}>Customer name</div>
        <input className="field-ctrl" placeholder="Name" value={name} onChange={e => setName(e.target.value)} />
        <input className="field-ctrl" style={{ marginTop: 6 }} inputMode="tel" placeholder="Contact number" value={phone} onChange={e => setPhone(e.target.value)} />
        <label className="f-check"><input type="checkbox" checked={other} onChange={e => setOther(e.target.checked)} /> Someone other than the store contact</label>
        </>}

        <div className="field-lbl" style={{ marginTop: 10 }}>Photos ({photos.length}/3){ok ? ' — two needed' : ''}</div>
        <div className="f-row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {photos.map((b, i) => <img key={i} className="f-thumb" src={URL.createObjectURL(b)} alt="" onClick={() => setPhotos(p => p.filter((_, j) => j !== i))} />)}
          {photos.length < 3 && <label className="btn btn-ghost btn-sm">📷 Add<input type="file" accept="image/*" capture="environment" hidden onChange={addPhoto} /></label>}
        </div>

        {ok && !workshop && (
          <>
            <div className="field-lbl" style={{ marginTop: 10 }}>Customer signature</div>
            <SignaturePad onChange={setSig} />
            {!sig && <><div className="field-lbl" style={{ marginTop: 8 }}>Reason customer would not sign (if applicable)</div>
              <input className="field-ctrl" value={noSign} onChange={e => setNoSign(e.target.value)} /></>}
          </>
        )}

        {err && <div className="form-msg err" style={{ marginTop: 8 }}>{err}</div>}
        <button className="btn btn-primary" style={{ width: '100%', marginTop: 12, minHeight: 46 }} onClick={save} disabled={busy}>{busy ? 'Saving…' : '💾 Save job card'}</button>
        <p className="text3" style={{ fontSize: 11, textAlign: 'center', marginTop: 6 }}>
          {ok && workshop ? 'A finished repair needs two photos.' : ok ? 'Successful service needs two photos and a signature, or the reason the customer would not sign.' : 'Unsuccessful outcomes need a note and are not marked Completed.'} Saved on the phone first, sent when there is signal.
        </p>
      </div>
      {cam && <CameraScan onClose={() => setCam(null)} onResult={t => { const r = cam; setCam(null); doScan(r, codeCandidates(t)[0] || t) }} />}
    </div>
  )
}

function SignaturePad({ onChange }) {
  const ref = useRef(null), drawing = useRef(false), drawn = useRef(false)
  useEffect(() => {
    const c = ref.current, r = c.getBoundingClientRect(), k = window.devicePixelRatio || 1
    c.width = r.width * k; c.height = r.height * k
    const g = c.getContext('2d'); g.scale(k, k); g.lineWidth = 2.2; g.lineCap = 'round'; g.strokeStyle = '#111'
  }, [])
  const pos = e => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const down = e => { e.preventDefault(); ref.current.setPointerCapture(e.pointerId); drawing.current = true; const g = ref.current.getContext('2d'); g.beginPath(); g.moveTo(...pos(e)) }
  const move = e => { if (!drawing.current) return; const g = ref.current.getContext('2d'); g.lineTo(...pos(e)); g.stroke(); drawn.current = true }
  const up = () => { if (!drawing.current) return; drawing.current = false; if (drawn.current) ref.current.toBlob(b => onChange(b), 'image/png') }
  const clear = () => { const c = ref.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); drawn.current = false; onChange(null) }
  return (
    <div>
      <canvas ref={ref} className="f-sig" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <button className="btn btn-ghost btn-sm" onClick={clear}>Clear signature</button>
    </div>
  )
}
