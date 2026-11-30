import { useState } from 'react'
import { getTape, setTape } from '../lib/labels'

// 🏷 Brother P-touch tape width: 24 mm (normal) or 18 mm (testing). Remembered on this device.
export function useTape() {
  const [tape, set] = useState(getTape)
  return [tape, t => { setTape(t); set(t) }]
}

export default function TapePicker({ tape, onChange }) {
  return (
    <span className="chip-pick" style={{ alignItems: "center" }} role="group" aria-label="P-touch tape width" title="Brother P-touch tape (TZe) in the printer">
      <span className="text3" style={{ fontSize: 11 }}>🏷 Tape</span>
      {[24, 18].map(t => (
        <button key={t} type="button" className={`chip-opt${tape === t ? ' on' : ''}`} onClick={() => onChange(t)}>{t} mm</button>
      ))}
    </span>
  )
}
