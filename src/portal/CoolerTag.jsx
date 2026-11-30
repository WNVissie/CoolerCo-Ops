import { useEffect, useState } from 'react'
import { rpcRead, isNetErr, NET_MSG } from '../lib/rpcRetry'
import './portal.css'

// 🧊 /k/<token> — the cooler sticker (script 065). No login. Finds the store the cooler stands at now and opens that
// store's customer portal with the cooler already chosen. Cooler not at a store / link switched off → a short page.
export default function CoolerTag({ token }) {
  const [state, setState] = useState(null)
  useEffect(() => {
    rpcRead('coolerco_cooler_tag_open', { p_token: token }).then(({ data, error }) => {
      if (error) return setState({ status: isNetErr(error) ? 'offline' : 'error', msg: error.message })
      if (data?.status === 'ok') { window.location.replace(`/p/${data.portal}?a=${encodeURIComponent(data.asset)}`); return }
      setState(data || { status: 'unknown' })
    })
  }, [token])

  const page = (icon, title, text) => (
    <div className="p-root">
      <header className="p-head"><div className="p-logo"><span>Cooler</span>CO</div></header>
      <main className="p-main">
        <div className="p-card p-center">
          <div className="p-big">{state ? icon : <span className="p-spin" />}</div>
          <h3>{title}</h3>
          <p>{text}</p>
          {state?.status === 'offline' && <button className="p-btn" onClick={() => window.location.reload()}>↻ Try again</button>}
        </div>
      </main>
      <footer className="p-foot">CoolerCo · Need help? Call your CoolerCo warehouse</footer>
    </div>
  )
  if (!state) return page('🧊', 'Opening…', 'Finding the store for this cooler.')
  if (state.status === 'not_at_store') return page('🏭', 'This cooler is with CoolerCo', `Cooler ${state.barcode || ''} is not at a store at the moment (it is in our warehouse or workshop). If it is standing at your store, please contact CoolerCo.`)
  if (state.status === 'link_off') return page('⏸', 'Not available', `Requests for ${state.store || 'this store'} are switched off. Please contact CoolerCo.`)
  if (state.status === 'offline') return page('📶', 'No connection', NET_MSG)
  if (state.status === 'unknown') return page('❔', 'Sticker not recognised', 'This sticker is not known to CoolerCo. Please contact CoolerCo.')
  return page('⚠️', 'Something went wrong', state.msg || 'Please try again later.')
}
