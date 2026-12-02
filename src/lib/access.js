import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// What the signed-in user may see in the menu (one small check per signed-in user, cached):
//   magnum  = may see Magnum / COM data (false for demo / Tiger users, script 049)
//   office  = system_admin, administrator, manager or supervisor (planner)
//   pick    = may pick coolers (office roles + stock controller / warehouse assistant, script 057)
// Older databases without these functions → everything stays visible (same as before).
//
// The cache is keyed to the signed-in user. Before 2026-12-02 it was kept for the whole
// page load, so signing out and in as someone else (e.g. testing a demo / Tiger login,
// then back as system admin) kept the previous user's menu until a full page reload.
const OPEN = { ready: false, magnum: true, office: true, pick: false }
let cache = null      // { uid, value }
let pending = null    // { uid, promise }
const listeners = new Set()

async function currentUid() {
  const { data } = await supabase.auth.getSession()
  return data?.session?.user?.id || null
}

async function fetchAccess() {
  const [blk, off, mine, pick] = await Promise.all([
    supabase.rpc('coolerco_magnum_blocked'),
    supabase.rpc('coolerco_has_role', { p_roles: ['system_admin', 'administrator', 'manager', 'supervisor'] }),
    supabase.rpc('coolerco_my_access'),
    supabase.rpc('coolerco_can_pick'), // 057: warehouse + office roles may pick
  ])
  // users with no CoolerCo access rows yet (RTMA office staff today) keep every page, as before
  const noRows = !mine.error && Array.isArray(mine.data) && mine.data.length === 0
  const office = off.error || noRows ? true : !!off.data
  const value = { ready: true, magnum: blk.error ? true : !blk.data, office, pick: office || (pick.error ? false : !!pick.data) }
  // a failed check (network blip, token being refreshed) is not cached — next screen tries again
  const failed = blk.error || off.error || mine.error
  return { value, failed }
}

async function loadAccess() {
  const uid = await currentUid()
  if (!uid) return { ...OPEN }
  if (cache?.uid === uid) return cache.value
  if (pending?.uid === uid) return pending.promise
  const promise = fetchAccess().then(({ value, failed }) => {
    if (!failed && pending?.uid === uid) cache = { uid, value }
    if (pending?.uid === uid) pending = null
    return value
  })
  pending = { uid, promise }
  return promise
}

// Signed in / out / switched user → forget the old answer and tell every open screen
supabase.auth.onAuthStateChange((_e, session) => {
  const uid = session?.user?.id || null
  if (cache?.uid === uid) return
  cache = null; pending = null
  listeners.forEach(fn => fn())
})

export function useAccess() {
  const [a, setA] = useState(cache?.value || OPEN)
  useEffect(() => {
    let on = true
    const refresh = () => loadAccess().then(x => on && setA(x))
    listeners.add(refresh)
    refresh()
    return () => { on = false; listeners.delete(refresh) }
  }, [])
  return a
}
// menu item rule: magnum = needs Magnum access · office = needs an office role
export const allowed = (item, a) => (!item.magnum || a.magnum) && (!item.office || a.office)
