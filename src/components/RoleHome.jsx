import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { num } from '../lib/helpers'

// One home per role (Wanda 2 Dec): the work for today, the same for every client.
//   admin      = administrator / system admin / CoolerCo office: all warehouses, all clients
//   supervisor = warehouse supervisor / planner: everything for their warehouse(s), all clients
//   warehouse  = stock controller / warehouse assistant: picking, loading, returns, bays
//   client     = client users, executives: only their own cases and stores
//   field      = drivers / technicians: the Field app
const ROLES = {
  admin:      { icon: '🛡️', label: 'Administrator', sub: 'All warehouses · all clients' },
  supervisor: { icon: '🧑‍💼', label: 'Warehouse supervisor', sub: 'Your warehouse · all clients' },
  warehouse:  { icon: '📦', label: 'Warehouse', sub: 'Picking, loading, returns and bays' },
  client:     { icon: '🏢', label: 'Client', sub: 'Your cases and stores only' },
  field:      { icon: '🚚', label: 'Driver / technician', sub: 'Your trips in the Field app' },
}

// tiles per role, in the order of the day
function tilesFor(role, a, c) {
  const T = {
    picking:  { icon: '📦', label: 'Picking', to: '/picking', hint: 'Choose and scan coolers for today\'s routes' },
    load:     { icon: '🚚', label: 'Load truck', href: '/field', hint: 'Field app → My trip → Load truck' },
    back:     { icon: '📥', label: 'Expected back', to: '/cases/action-required', count: c.back, alert: c.backLate, hint: c.backLate ? `${num(c.backLate)} overdue · scan them at receiving` : 'Coolers on their way back to the warehouse' },
    bays:     { icon: '🏭', label: 'Bay board', to: '/wms/bays', hint: 'Where every cooler is in the warehouse' },
    labels:   { icon: '🏷', label: 'Asset labels', to: '/wms/labels', hint: 'Print barcodes and cooler stickers' },
    scan:     { icon: '📷', label: 'Scan / touch', to: '/scan', hint: 'Scan coolers into a bay' },
    stock:    { icon: '🧊', label: 'Asset stock', to: '/stock', hint: 'Stock per warehouse, bay and model' },
    ar:       { icon: '🧭', label: 'Action required', to: '/cases/action-required', count: c.ar, alert: c.ar, hint: 'Reschedule or cancel cases that could not be done' },
    overdue:  { icon: '⏰', label: 'Overdue cases', to: '/cases/calendar', count: c.overdue, alert: c.overdue, hint: 'Open cases past their due date' },
    approve:  { icon: '📨', label: 'Waiting for approval', to: '/requests', count: c.approve, hint: 'Customer and portal requests' },
    inbox:    { icon: '📥', label: 'Inbox', to: '/inbox', count: c.inbox, alert: c.inbox, hint: 'Alerts, customer queries, contact updates' },
    cases:    { icon: '🔧', label: 'Open cases', to: '/cases?client=ALL', count: c.open, hint: 'Every open case, all clients' },
    mycases:  { icon: '🔧', label: 'My open cases', to: '/cases?client=ALL', count: c.open, hint: 'Your open cases and their status' },
    newcase:  { icon: '➕', label: 'Log a case', to: '/cases/new', hint: 'Delivery, removal, replacement or repair' },
    calendar: { icon: '📅', label: 'Case calendar', to: '/cases/calendar', hint: 'Due dates and SLA per day' },
    crew:     { icon: '👷', label: 'Field crew', to: '/crew', hint: 'Who drives which route today' },
    routes:   { icon: '🗺️', label: 'Routes', to: '/routes', hint: 'Today\'s routes from RouteIQ' },
    com:      { icon: '📤', label: 'COM uploads', to: '/com-updates', hint: 'Files to send to COM, in order' },
    stores:   { icon: '🏪', label: 'Stores & portal links', to: '/portal-access', hint: 'Your stores, links and QR stickers' },
    audits:   { icon: '🔍', label: 'Asset audits', to: '/audits', hint: 'Audits and coolers not seen at their store' },
    users:    { icon: '👥', label: 'Users & roles', to: '/users', hint: 'Who sees what' },
    setup:    { icon: '⚙️', label: 'Setup', to: '/setup', hint: 'Locations, catalogue, tracking' },
    field:    { icon: '📱', label: 'Open the Field app', href: '/field', hint: 'My trip, job cards, scanning', big: true },
  }
  const pick = keys => keys.map(k => T[k]).filter(Boolean)
  const magnum = x => (a.magnum ? x : [])
  if (role === 'warehouse') return pick(['picking', 'load', 'back', 'bays', 'labels', 'scan', 'stock'])
  if (role === 'client') return pick(['mycases', 'newcase', 'approve', 'overdue', 'stores', 'calendar'])
  if (role === 'field') return pick(['field'])
  const sup = ['ar', 'overdue', 'approve', 'inbox', 'cases', 'picking', 'back', 'crew', ...magnum(['routes']), 'newcase', 'calendar', 'bays']
  if (role === 'supervisor') return pick(sup)
  return pick([...magnum(['com']), ...sup, 'audits', 'users', 'setup'])
}

function Tile({ t }) {
  const body = (
    <>
      <div className="rh-top"><span className="rh-icon">{t.icon}</span>
        {t.count != null && <span className={`rh-count${t.alert ? ' alert' : ''}`}>{num(t.count)}</span>}</div>
      <div className="rh-label">{t.label}</div>
      <div className="rh-hint">{t.hint}</div>
    </>
  )
  const cls = `rh-tile${t.big ? ' big' : ''}`
  return t.href ? <a className={cls} href={t.href}>{body}</a> : <Link className={cls} to={t.to}>{body}</Link>
}

export default function RoleHome({ access }) {
  const own = access.home || 'admin'
  const canPreview = access.sysAdmin || own === 'admin'
  const [view, setView] = useState(() => (canPreview && localStorage.getItem('cc_home_view')) || own)
  const [c, setC] = useState({})
  const role = canPreview ? view : own
  const wh = role === 'supervisor' || role === 'warehouse' ? access.warehouses : []

  useEffect(() => { if (canPreview) try { localStorage.setItem('cc_home_view', view) } catch { /* private mode */ } }, [view, canPreview])

  // counts for the tiles, all at once; anything that fails just shows no number
  useEffect(() => {
    if (role === 'field') return
    let live = true
    const now = new Date().toISOString()
    const open = () => supabase.from('coolerco_all_cases').select('case_number', { count: 'exact', head: true }).eq('is_open', true)
    const whOnly = q => (wh.length === 1 ? q.eq('warehouse_code', wh[0]) : q)
    Promise.allSettled([
      supabase.rpc('coolerco_ar_list', { p_client: null, p_warehouse: wh.length === 1 ? wh[0] : null }),
      supabase.rpc('coolerco_expected_returns_list', { p_warehouse: wh.length === 1 ? wh[0] : null, p_status: 'open' }),
      whOnly(supabase.from('coolerco_cases').select('case_number', { count: 'exact', head: true }).eq('status_reason', 'Waiting for Approval')),
      supabase.rpc('coolerco_inbox_counts'),
      open(),
      open().lt('end_date', now),
    ]).then(([ar, back, appr, inbox, all, late]) => {
      if (!live) return
      const v = r => (r.status === 'fulfilled' && !r.value.error ? r.value : null)
      const backRows = v(back)?.data || null
      setC({
        ar: v(ar)?.data ? v(ar).data.length : null,
        back: backRows ? backRows.length : null,
        backLate: backRows ? backRows.filter(r => r.overdue).length : 0,
        approve: v(appr)?.count ?? null,
        inbox: v(inbox)?.data ? (v(inbox).data.alerts || 0) + (v(inbox).data.queries || 0) + (v(inbox).data.contacts || 0) : null,
        open: v(all)?.count ?? null,
        overdue: v(late)?.count ?? null,
      })
    })
    return () => { live = false }
  }, [role, wh.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  const r = ROLES[role] || ROLES.admin
  const tiles = tilesFor(role, access, c)
  return (
    <div className="card rh-card">
      <div className="rh-head">
        <div>
          <div className="rh-title">{r.icon} {r.label}</div>
          <div className="text3" style={{ fontSize: 11 }}>
            {r.sub}{wh.length ? ` · ${wh.join(', ')}` : ''}{canPreview && view !== own ? ' · preview (numbers are yours)' : ''}
          </div>
        </div>
        {canPreview && (
          <div className="rh-views" role="tablist" aria-label="Home page for">
            {Object.entries(ROLES).map(([k, x]) => (
              <button key={k} className={`chip-opt${view === k ? ' on' : ''}`} onClick={() => setView(k)} title={`Home page for: ${x.label}`}>{x.icon} {x.label}</button>
            ))}
          </div>
        )}
      </div>
      <div className="rh-grid">{tiles.map(t => <Tile key={t.label} t={t} />)}</div>
    </div>
  )
}
