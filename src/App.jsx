import { lazyPage } from './lib/lazyPage'
import { useState, useEffect, lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Sidebar from './components/Sidebar'
import InboxAlarm from './components/InboxAlarm'
import { supabase } from './lib/supabase'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'

// Pages load on first visit (lazy) so the first screen opens fast
const Assets = lazyPage(() => import('./pages/Assets'))
const Cases = lazyPage(() => import('./pages/Cases'))
const Scan = lazyPage(() => import('./pages/Scan'))
const ComTouchExport = lazyPage(() => import('./pages/ComTouchExport'))
const StocktakeExceptions = lazyPage(() => import('./pages/StocktakeExceptions'))
const ScanReport = lazyPage(() => import('./pages/ScanReport'))
const CaseAssetExceptions = lazyPage(() => import('./pages/CaseAssetExceptions'))
const ClosureDiscrepancies = lazyPage(() => import('./pages/ClosureDiscrepancies'))
const CaseFlags = lazyPage(() => import('./pages/CaseFlags'))
const CaseCalendar = lazyPage(() => import('./pages/CaseCalendar'))
const ActionDesk = lazyPage(() => import('./pages/ActionDesk'))
const Audits = lazyPage(() => import('./pages/Audits'))
const FieldCrew = lazyPage(() => import('./pages/FieldCrew'))
const TestRoutes = lazyPage(() => import('./pages/TestRoutes'))
const ComUpdates = lazyPage(() => import('./pages/ComUpdates'))
const Picking = lazyPage(() => import('./pages/Picking'))
const Routes_ = lazyPage(() => import('./pages/Routes'))
const AssetStock = lazyPage(() => import('./pages/AssetStock'))
const LocationCheck = lazyPage(() => import('./pages/LocationCheck'))
const StockRecon = lazyPage(() => import('./pages/StockRecon')) // 🧾 Magnum stock recon CoolerCo vs COM (085)
const Setup = lazyPage(() => import('./pages/Setup'))
const Users = lazyPage(() => import('./pages/Users'))
const CaseNew = lazyPage(() => import('./pages/CaseNew'))
const Catalogue = lazyPage(() => import('./pages/Catalogue'))
const Requests = lazyPage(() => import('./pages/Requests'))
const Inbox = lazyPage(() => import('./pages/Inbox'))
const PortalAccess = lazyPage(() => import('./pages/PortalAccess'))
const Concessionaires = lazyPage(() => import('./pages/Concessionaires'))
const NewCase = lazyPage(() => import('./pages/NewCase'))
const CustomerPortal = lazyPage(() => import('./pages/CustomerPortal'))
const Receiving = lazyPage(() => import('./pages/wms/Receiving'))
const Transfers = lazyPage(() => import('./pages/wms/Transfers'))
const Stocktake = lazyPage(() => import('./pages/wms/Stocktake'))
const Dispatch = lazyPage(() => import('./pages/wms/Dispatch'))
const Labels = lazyPage(() => import('./pages/wms/Labels'))
const BayBoard = lazyPage(() => import('./pages/wms/BayBoard'))

export default function App() {
  // Desktop: collapse to icons (remembered). Phone: menu slides in over the page.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => { try { return localStorage.getItem('cc_nav_collapsed') === '1' } catch { return false } })
  const [mobileOpen, setMobileOpen] = useState(false)
  // Menu style (remembered): 'sidebar' = fixed bar on the left · 'menu' = ☰ button, menu slides in over the page
  const [navMode, setNavMode] = useState(() => { try { return localStorage.getItem('cc_nav_mode') === 'menu' ? 'menu' : 'sidebar' } catch { return 'sidebar' } })
  const isPhone = () => window.matchMedia('(max-width: 768px)').matches
  useEffect(() => { try { localStorage.setItem('cc_nav_collapsed', sidebarCollapsed ? '1' : '0') } catch { /* ignore */ } }, [sidebarCollapsed])
  useEffect(() => { try { localStorage.setItem('cc_nav_mode', navMode) } catch { /* ignore */ } }, [navMode])
  // Escape closes the slide-in menu
  useEffect(() => {
    if (!mobileOpen) return
    const esc = e => e.key === 'Escape' && setMobileOpen(false)
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [mobileOpen])
  const toggleNav = () => (isPhone() || navMode === 'menu' ? setMobileOpen(o => !o) : setSidebarCollapsed(c => !c))
  const switchNavMode = () => { setMobileOpen(false); setNavMode(m => (m === 'menu' ? 'sidebar' : 'menu')) }
  const [session, setSession] = useState(undefined) // undefined = still checking
  const [inbox, setInbox] = useState({})            // what is waiting (from the alarm's 30 s check)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  if (session === undefined) return <div className="load-state" style={{ height: '100dvh' }}><span className="spinner" /></div>
  if (!session) return <Login />

  return (
    <BrowserRouter>
      <div className={`app-shell${navMode === 'menu' ? ' nav-menu-mode' : ''}`}>
        <Sidebar collapsed={navMode === 'sidebar' && sidebarCollapsed} navMode={navMode} onSwitchMode={switchNavMode} onToggle={toggleNav} mobileOpen={mobileOpen} onNavigate={() => setMobileOpen(false)}
          user={session.user} onSignOut={() => supabase.auth.signOut()} inboxCount={inbox.alerts || 0} inboxUrgent={!!inbox.urgent} />
        {mobileOpen && <div className="nav-scrim" onClick={() => setMobileOpen(false)} />}
        <div className="main-area">
          <button className={`topbar-hamburger${mobileOpen ? ' is-open' : ''}`} onClick={() => setMobileOpen(true)} aria-label={inbox.alerts ? `Open menu, ${inbox.alerts} alerts waiting` : 'Open menu'}><span className="hamb-ico" aria-hidden="true">☰</span><span className="hamb-brand" aria-hidden="true">CoolerCo-Ops</span>{inbox.alerts > 0 && <span className={`nav-badge on-btn${inbox.urgent ? ' urgent' : ''}`}>{inbox.alerts}</span>}</button>
          <InboxAlarm onCounts={setInbox} />
          <Suspense fallback={<div className="load-state"><span className="spinner" /> Loading…</div>}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/assets" element={<Assets />} />
              <Route path="/cases" element={<Cases />} />
              <Route path="/cases/new" element={<CaseNew />} />
              <Route path="/scan" element={<Scan />} />
              <Route path="/scan/export" element={<ComTouchExport />} />
              <Route path="/scan/stocktake" element={<StocktakeExceptions />} />
              <Route path="/scan/report" element={<ScanReport />} />
              <Route path="/cases/asset-at-pos" element={<CaseAssetExceptions />} />
              <Route path="/cases/closure-discrepancies" element={<ClosureDiscrepancies />} />
              <Route path="/cases/flags" element={<CaseFlags />} />
              <Route path="/cases/calendar" element={<CaseCalendar />} />
              <Route path="/cases/action-required" element={<ActionDesk />} />
              <Route path="/audits" element={<Audits />} />
              <Route path="/crew" element={<FieldCrew />} />
              <Route path="/test-routes" element={<TestRoutes />} />
              <Route path="/com-updates" element={<ComUpdates />} />
              <Route path="/picking" element={<Picking />} />
              <Route path="/routes" element={<Routes_ />} />
              <Route path="/stock" element={<AssetStock />} />
              <Route path="/stock/check" element={<LocationCheck />} />
              <Route path="/stock/recon" element={<StockRecon />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/users" element={<Users />} />
              <Route path="/catalogue" element={<Catalogue />} />
              <Route path="/requests" element={<Requests />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/portal-access" element={<PortalAccess />} />
              <Route path="/concessionaires" element={<Concessionaires />} />
              <Route path="/wms/receiving" element={<Receiving />} />
              <Route path="/wms/transfers" element={<Transfers />} />
              <Route path="/wms/stocktake" element={<Stocktake />} />
              <Route path="/wms/dispatch" element={<Dispatch />} />
              <Route path="/wms/labels" element={<Labels />} />
              <Route path="/wms/bays" element={<BayBoard />} />
              <Route path="/portal" element={<CustomerPortal />} />
              <Route path="/newcase" element={<NewCase />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </div>
      </div>
    </BrowserRouter>
  )
}
