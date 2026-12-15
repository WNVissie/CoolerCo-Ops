import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'

// 👤 COM users (script 063): which COM portal username a step is notified under.
//   Field person (slot) → office user → the warehouse's logistics / workshop default → the warehouse (office) user.
//   COM shows the step as created "By Portal/mobile" by that user. CoolerCo never stores COM passwords.
export default function ComUsers({ onMissing }) {
  const [d, setD] = useState(null)
  const [msg, setMsg] = useState(null)
  const [open, setOpen] = useState({ wh: true, slots: false, users: false })
  const [q, setQ] = useState('')
  const load = useCallback(() => {
    supabase.rpc('coolerco_com_users').then(({ data, error }) => {
      if (error) { if (/Could not find|does not exist/i.test(error.message)) onMissing?.(); else setMsg({ t: 'err', s: error.message }) } else setD(data)
    })
  }, [onMissing])
  useEffect(() => { load() }, [load])
  const set = async (what, id, value, label) => {
    const { error } = await supabase.rpc('coolerco_com_user_set', { p_what: what, p_id: id, p_value: value })
    setMsg(error ? { t: 'err', s: error.message } : { t: 'ok', s: `Saved ${label}.` })
    load()
  }
  if (!d) return <div className="card">{msg ? <div className={`form-msg ${msg.t}`}>{msg.s}</div> : <span className="spinner" />}</div>
  // 🔎 one search over all three lists: warehouse, slot (person / RouteIQ name / COM user), office user (e-mail / COM user)
  const term = q.trim().toLowerCase()
  const hit = (...xs) => !term || xs.some(x => String(x ?? '').toLowerCase().includes(term))
  const whs = d.warehouses.filter(w => hit(w.code, w.name, w.logistics, w.workshop, w.office))
  const slots = d.slots.filter(s => hit(s.warehouse, s.type, s.slot_no, s.person, s.routeiq, s.com_portal_user))
  const users = d.users.filter(u => hit(u.email, u.roles, u.warehouses, u.com_portal_user))
  const isOpen = term ? { wh: whs.length > 0, slots: slots.length > 0, users: users.length > 0 } : open
  const Sec = p => <Section {...p} open={isOpen} setOpen={term ? () => {} : setOpen} />
  const n = (shown, all) => term ? `${shown} of ${all}` : String(all)
  return (
    <div className="card">
      {msg && <div className={`form-msg ${msg.t}`}>{msg.s}</div>}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
        <label><input type="checkbox" checked={!!d.auto_wpt} onChange={e => confirm(`${e.target.checked ? 'Switch ON' : 'Switch OFF'}: route finalised → WITHIN PROPOSED TIME (Magnum)?`) && set('auto_wpt', null, String(e.target.checked), 'auto WPT')} /> 🗺 Route finalised → WITHIN PROPOSED TIME (Magnum only{' · on TEST only test routes'})</label>
        <label><input type="checkbox" checked={!!d.send_routing} onChange={e => confirm(`${e.target.checked ? 'Send' : 'Stop sending'} Portal User Router To / Routed On to COM?\n(Switch off once Magnum approves the CoolerCo Field app for the drivers. WPT, Asset Delivered and ASSET PICKED are still sent.)`) && set('send_routing', 'MAGNUM', String(e.target.checked), 'routing switch')} /> 🚚 Send routing to COM (Magnum)</label>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '8px 0' }}>
        <input className="field-ctrl" style={{ width: 280, maxWidth: '100%' }} value={q} onChange={e => setQ(e.target.value)}
          placeholder="🔎 Search COM user, name, slot or warehouse (e.g. RTMAPE, Thabo, JHB)" />
        {q && <button className="btn btn-ghost btn-sm" onClick={() => setQ('')}>✕ Clear</button>}
        {term && !whs.length && !slots.length && !users.length && <span className="text3" style={{ fontSize: 11 }}>Nothing matches “{q}”.</span>}
      </div>
      <Sec k="wh" title={`🏭 Warehouse defaults (${n(whs.length, d.warehouses.length)})`}>
        {d.has_wh_switch && <div className="text3" style={{ fontSize: 11, margin: '2px 0 6px' }}>{d.has_wh_level
          ? '📤 COM uploads per warehouse: Off = the warehouse keeps working in COM as today · Routing and picking = only WPT, routing, ASSET PICKED and OUT OF STOCK go to COM, drivers close in COM · All steps = closures and repairs go too. Tiger and other clients are not affected.'
          : '📤 COM uploads: only warehouses switched ON queue COM lines (WPT, closures, repairs). Switched OFF = that warehouse keeps working in COM as today; Tiger and other clients are not affected.'}</div>}
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Warehouse</th>{d.has_wh_switch && <th>📤 COM uploads</th>}<th>Logistics (WPT, picking)</th><th>Workshop (Repair at Workshop, Decal)</th><th>Office / fallback</th></tr></thead><tbody>
          {whs.map(w => <tr key={w.code}><td><b>{w.code}</b> <span className="text3">{w.name}</span></td>
            {d.has_wh_switch && <td>{d.has_wh_level ? <WhLevel w={w} set={set} /> : <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
              <input type="checkbox" checked={!!w.uploads_on} onChange={e => confirm(e.target.checked
                ? `Switch ON COM uploads for ${w.code} (${w.name || ''})?\n\nFrom now on routes, picks, field closures and repairs in this warehouse queue lines for the COM files.`
                : `Switch OFF COM uploads for ${w.code} (${w.name || ''})?\n\nNew COM lines for this warehouse are no longer queued. Lines already queued stay on the upload list.`)
                && set('wh_uploads', w.code, String(e.target.checked), `${w.code} COM uploads ${e.target.checked ? 'ON' : 'OFF'}`)} />
              <span className={`tag ${w.uploads_on ? 'tag-green' : 'tag-neutral'}`}>{w.uploads_on ? 'ON' : 'OFF'}</span></label>}</td>}
            <td><Cell v={w.logistics} ph={w.office} onSave={v => set('wh_logistics', w.code, v, `${w.code} logistics user`)} /></td>
            <td><Cell v={w.workshop} ph={w.office} onSave={v => set('wh_workshop', w.code, v, `${w.code} workshop user`)} /></td>
            <td><Cell v={w.office} onSave={v => set('wh_office', w.code, v, `${w.code} office user`)} /></td></tr>)}
        </tbody></table></div>
      </Sec>
      <Sec k="slots" title={`👷 Drivers & technicians (${n(slots.length, d.slots.length)} slots)`}>
        <div className="text3" style={{ fontSize: 11 }}>Empty = the RouteIQ name is used (they are the same COM portal users today).</div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>Slot</th><th>Person</th><th>RouteIQ</th><th>COM portal user</th></tr></thead><tbody>
          {slots.map(s => <tr key={s.id} style={{ opacity: s.active ? 1 : 0.5 }}><td>{s.warehouse} · {s.type} {s.slot_no}</td><td>{s.person || '—'}{s.has_login ? ' 🔑' : ''}</td>
            <td className="mono">{s.routeiq}</td><td><Cell v={s.com_portal_user} ph={s.routeiq} onSave={v => set('slot', s.id, v, `${s.routeiq || 'slot'} COM user`)} /></td></tr>)}
        </tbody></table></div>
      </Sec>
      <Sec k="users" title={`🧑‍💼 Office users (${n(users.length, d.users.length)})`}>
        <div className="text3" style={{ fontSize: 11 }}>Used when an office user closes a case or picks. Empty = the warehouse default.</div>
        <div className="table-wrap"><table className="tbl"><thead><tr><th>User</th><th>Roles · warehouse</th><th>COM portal user</th></tr></thead><tbody>
          {users.map(u => <tr key={u.user_id}><td>{u.email}</td><td style={{ fontSize: 11 }}>{u.roles}{u.warehouses ? ` · ${u.warehouses}` : ''}</td>
            <td><Cell v={u.com_portal_user} onSave={v => set('user', u.user_id, v, `${u.email} COM user`)} /></td></tr>)}
        </tbody></table></div>
      </Sec>
    </div>
  )
}

const LEVELS = [['off', 'Off', 'tag-neutral'], ['routing', 'Routing and picking', 'tag-blue'], ['all', 'All steps', 'tag-green']]
const LEVEL_NOTE = {
  off: 'New COM lines for this warehouse are no longer queued. Lines already queued stay on the upload list.',
  routing: 'Only WITHIN PROPOSED TIME, the routing case update, ASSET PICKED and OUT OF STOCK are queued. Drivers close cases in COM; closures and repairs are not queued.',
  all: 'Routes, picks, field closures and repairs in this warehouse queue lines for the COM files.',
}
// 087: Off / Routing and picking / All steps per warehouse (administrators only; the server checks)
function WhLevel({ w, set }) {
  const cur = w.uploads_level || (w.uploads_on ? 'all' : 'off')
  const tag = LEVELS.find(l => l[0] === cur) || LEVELS[0]
  return <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
    <select className="field-ctrl" style={{ fontSize: 12 }} value={cur} onChange={e => {
      const v = e.target.value, label = LEVELS.find(l => l[0] === v)[1]
      if (confirm(`Set COM uploads for ${w.code} (${w.name || ''}) to ${label}?\n\n${LEVEL_NOTE[v]}`)) set('wh_uploads', w.code, v, `${w.code} COM uploads: ${label}`)
    }}>{LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    <span className={`tag ${tag[2]}`}>{tag[1]}</span>
  </div>
}

function Section({ k, title, children, open, setOpen }) {
  return <div style={{ margin: '8px 0' }}>
    <button className="btn btn-ghost btn-sm" onClick={() => setOpen(o => ({ ...o, [k]: !o[k] }))}>{open[k] ? '▾' : '▸'} {title}</button>
    {open[k] && <div style={{ marginTop: 6 }}>{children}</div>}
  </div>
}

function Cell({ v, ph, onSave }) {
  const [x, setX] = useState(v || '')
  useEffect(() => { setX(v || '') }, [v])
  return <input className="field-ctrl mono" style={{ width: 160, fontSize: 12 }} value={x} placeholder={ph || ''}
    onChange={e => setX(e.target.value.trim())} onBlur={() => x !== (v || '') && onSave(x)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} />
}
