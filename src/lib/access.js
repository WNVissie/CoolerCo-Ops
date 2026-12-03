import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// What the signed-in user may see in the menu (one small check per session, cached):
//   magnum  = may see Magnum / COM data (false for demo / Tiger users, script 049)
//   office  = system_admin, administrator, manager or supervisor (planner)
//   pick    = may pick coolers (office roles + stock controller / warehouse assistant, script 057)
// Older databases without these functions → everything stays visible (same as before).
let cache = null
// Forget who-may-do-what when someone signs in or out (Field app: switching from a driver login to a
// supervisor login must not keep the driver's menu until the app reloads).
supabase.auth.onAuthStateChange(event => {
  if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') cache = null
})
async function loadAccess() {
  if (cache) return cache
  const [blk, off, mine, pick] = await Promise.all([
    supabase.rpc('coolerco_magnum_blocked'),
    supabase.rpc('coolerco_has_role', { p_roles: ['system_admin', 'administrator', 'manager', 'supervisor'] }),
    supabase.rpc('coolerco_my_access'),
    supabase.rpc('coolerco_can_pick'), // 057: warehouse + office roles may pick
  ])
  // users with no CoolerCo access rows yet (RTMA office staff today) keep every page, as before
  const noRows = !mine.error && Array.isArray(mine.data) && mine.data.length === 0
  const office = off.error || noRows ? true : !!off.data
  const rows = !mine.error && Array.isArray(mine.data) ? mine.data : []
  const roles = rows.map(r => r.role)
  const has = (...x) => roles.some(r => x.includes(r))
  // which home page fits this user (Dashboard → RoleHome). No rows / no answer = RTMA office = administrator view.
  let home = 'admin'
  if (!noRows && !mine.error) {
    if (rows.some(r => !r.client && !r.warehouse && ['system_admin', 'administrator', 'manager', 'supplier'].includes(r.role))) home = 'admin'
    else if (has('administrator', 'manager', 'supervisor')) home = 'supervisor'
    else if (has('stock_controller', 'warehouse_assistant')) home = 'warehouse'
    else if (has('client', 'viewer', 'contractor_admin')) home = 'client'
    else if (has('driver', 'technician')) home = 'field'
  }
  const uniq = a => [...new Set(a.filter(Boolean))]
  cache = {
    ready: true, magnum: blk.error ? true : !blk.data, office, pick: office || (pick.error ? false : !!pick.data),
    home, roles, warehouses: uniq(rows.filter(r => !r.client).map(r => r.warehouse)), clients: uniq(rows.map(r => r.client)),
    sysAdmin: noRows || has('system_admin'),
  }
  return cache
}
export function useAccess() {
  const [a, setA] = useState(cache || { ready: false, magnum: true, office: true, pick: false, home: 'admin', roles: [], warehouses: [], clients: [], sysAdmin: false })
  useEffect(() => { let on = true; loadAccess().then(x => on && setA(x)); return () => { on = false } }, [])
  return a
}
// menu item rule: magnum = needs Magnum access · office = needs an office role
export const allowed = (item, a) => (!item.magnum || a.magnum) && (!item.office || a.office)
