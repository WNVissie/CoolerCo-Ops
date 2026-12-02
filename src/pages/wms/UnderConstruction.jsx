import { Link } from 'react-router-dom'
import Topbar from '../../components/Topbar'

// WMS pages that are planned but not built yet (Wanda 2 Dec: "under construction" with what they will do).
// The old forms wrote to coolerco_wms_* tables that were never created, so they only showed errors.
export default function UnderConstruction({ icon, title, intro, steps = [], today = [], note }) {
  return (
    <>
      <Topbar title={`${icon} ${title}`} sub="Under construction" />
      <div className="page-content">
        <div className="card" style={{ maxWidth: 760 }}>
          <div className="card-header"><span className="card-title">🚧 Under construction</span><span className="tag tag-orange">Coming soon</span></div>
          <div style={{ padding: '4px 14px 14px', fontSize: 12.5, lineHeight: 1.5 }}>
            <p style={{ marginTop: 0 }}>{intro}</p>
            {steps.length > 0 && <>
              <div className="lbl" style={{ marginTop: 10 }}>How it will work</div>
              <ol style={{ margin: '4px 0 0 18px', padding: 0 }}>{steps.map((s, i) => <li key={i} style={{ marginBottom: 3 }}>{s}</li>)}</ol>
            </>}
            {today.length > 0 && <>
              <div className="lbl" style={{ marginTop: 12 }}>Until then, use</div>
              <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{today.map(t => <li key={t.to} style={{ marginBottom: 3 }}><Link to={t.to}>{t.label}</Link>{t.why ? ` — ${t.why}` : ''}</li>)}</ul>
            </>}
            {note && <div className="text3" style={{ marginTop: 12, fontSize: 11 }}>{note}</div>}
          </div>
        </div>
      </div>
    </>
  )
}
