// Asset labels — re-print the COM barcode (Wanda: QR + the number in text) for a Brother P-touch, 24 mm TZe tape.
// Browser: the label is drawn here (canvas) — no server needed. Two ways to print:
//  1. one label  → PNG image → phone "Share" → Brother app (iPrint&Label / Design&Print), or download on a PC
//  2. a batch    → CSV for P-touch Editor (PC): link it to a template with a QR + text field, print the run in bay order

// Tape (Wanda 30 Nov: TZe 24 mm, 18 mm for testing). The P-touch prints about 18 mm high on 24 mm tape and
// about 14 mm on 18 mm tape (kept a little inside the printable band). Drawn at 360 dpi. Choice remembered per device.
const DPI = 360
const mm = v => Math.round(v / 25.4 * DPI)
export const TAPES = {
  24: { tape: 24, print: 18, asset: 58, store: 66 },
  18: { tape: 18, print: 14, asset: 50, store: 58 },
}
export const getTape = () => { try { return localStorage.getItem('cc_tape') === '18' ? 18 : 24 } catch { return 24 } }
export const setTape = t => { try { localStorage.setItem('cc_tape', String(t)) } catch { /* private mode */ } }
const tapeOf = t => TAPES[t] || TAPES[getTape()]

// Asset label: QR = the barcode number only (reps scan it with their Magnum apps) + the number in text.
export async function labelPng({ bar_code, local_code, model, warehouse }, tape) {
  const T = tapeOf(tape), H = mm(T.print), W = mm(T.asset), k = T.print / 18
  const QR = await import('qrcode')
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
  // QR = exactly what the current labels hold: the barcode number
  const qr = document.createElement('canvas')
  await QR.toCanvas(qr, String(bar_code), { errorCorrectionLevel: 'M', margin: 0, width: H, color: { dark: '#000', light: '#fff' } })
  g.drawImage(qr, 0, 0, H, H)
  // Text: the number big, then local code / model / warehouse small (for a quick "right cooler?" check)
  const x = H + mm(2.5), maxW = W - x - mm(1)
  g.fillStyle = '#000'; g.textBaseline = 'top'
  let size = mm(6.8 * k)
  g.font = `700 ${size}px Arial, Helvetica, sans-serif`
  while (g.measureText(bar_code).width > maxW && size > mm(4 * k)) { size -= 2; g.font = `700 ${size}px Arial, Helvetica, sans-serif` }
  g.fillText(String(bar_code), x, mm(0.6))
  const small = mm(2.6 * k)
  g.font = `400 ${small}px Arial, Helvetica, sans-serif`
  const lines = [local_code && `Local ${local_code}`, model, warehouse].filter(Boolean)
  lines.slice(0, k < 0.9 ? 2 : 3).forEach((t, i) => {
    let s = String(t)
    while (g.measureText(s).width > maxW && s.length > 4) s = s.slice(0, -2)
    g.fillText(s === String(t) ? s : s + '…', x, mm(0.6) + size + mm(0.8) + i * (small + mm(0.5)))
  })
  return new Promise(res => c.toBlob(res, 'image/png'))
}

// Phone: hand the image to the Brother app (Share sheet). PC / no share: download it.
export async function shareOrDownload(blob, name) {
  const file = new File([blob], name, { type: 'image/png' })
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return 'shared' } catch (e) { if (e?.name === 'AbortError') return 'cancelled' }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
  return 'downloaded'
}

// 🖨 Straight to the printer: the browser's own print window with a page the size of 24 mm tape.
// PC: pick the Brother P-touch (its Windows/Mac driver). Android: needs Brother's free "Print Service Plugin"
// (Play Store) so the P-touch shows in the print list. iPhone: P-touch is not an AirPrint printer → use the Brother app.
export function printDirect(blobs, tape, len) {
  const T = tapeOf(tape), w = len || T.asset
  return new Promise(resolve => {
    const urls = blobs.map(b => URL.createObjectURL(b))
    const f = document.createElement('iframe')
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
    document.body.appendChild(f)
    const d = f.contentDocument
    d.open()
    d.write(`<!doctype html><html><head><title>Labels</title><style>
      @page { size: ${w + 6}mm ${T.tape}mm; margin: 0 }
      html, body { margin: 0; padding: 0 }
      .l { width: ${w + 6}mm; height: ${T.tape}mm; display: flex; align-items: center; justify-content: center; page-break-after: always; break-after: page }
      .l:last-child { page-break-after: auto; break-after: auto }
      img { width: ${w}mm; height: ${T.print}mm; display: block }
    </style></head><body>${urls.map(u => `<div class="l"><img src="${u}"></div>`).join('')}</body></html>`)
    d.close()
    const done = () => { setTimeout(() => { urls.forEach(u => URL.revokeObjectURL(u)); f.remove() }, 1000); resolve('printed') }
    const imgs = [...d.images]
    Promise.all(imgs.map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r }))).then(() => {
      f.contentWindow.addEventListener('afterprint', done, { once: true })
      f.contentWindow.focus(); f.contentWindow.print()
      setTimeout(done, 60000) // some browsers never send afterprint
    })
  })
}
export const isIphone = () => /iPhone|iPad|iPod/i.test(navigator.userAgent)

const labelBlob = (asset, tape) => labelPng({
  bar_code: asset.bar_code, local_code: asset.local_code,
  model: asset.product_variant || asset.product_base,
  warehouse: asset.warehouse || String(asset.assign_account || '').replace(/^RTMA\s+/, ''),
}, tape)
export async function printLabelDirect(assets, tape = getTape()) {
  const list = Array.isArray(assets) ? assets : [assets]
  return printDirect(await Promise.all(list.map(a => labelBlob(a, tape))), tape)
}

export async function printLabel(asset, tape = getTape()) {
  return shareOrDownload(await labelBlob(asset, tape), `label-${asset.bar_code}.png`)
}

// 🏪 Store sticker for the cooler / counter: the store's customer-portal QR (same link as the A5 sheet) +
// "CoolerCo · scan to report a fault" + store name. 24 mm tape: QR 18 mm square (fine for a phone camera at
// 10-20 cm); 18 mm tape: QR 14 mm - still reads, but test it with a phone before printing a batch.
export async function storeStickerPng({ url, name, code }, tape) {
  const T = tapeOf(tape), H = mm(T.print), W = mm(T.store), k = T.print / 18
  const QR = await import('qrcode')
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
  const qr = document.createElement('canvas')
  await QR.toCanvas(qr, String(url), { errorCorrectionLevel: 'L', margin: 0, width: H, color: { dark: '#000', light: '#fff' } })
  g.drawImage(qr, 0, 0, H, H)
  const x = H + mm(2.2), maxW = W - x - mm(0.8)
  const fit = (t, weight, size) => {
    g.font = `${weight} ${size}px Arial, Helvetica, sans-serif`
    let s = String(t || '')
    while (g.measureText(s).width > maxW && s.length > 4) s = s.slice(0, -2)
    return s === String(t || '') ? s : s + '…'
  }
  g.fillStyle = '#000'; g.textBaseline = 'top'
  let y = mm(0.3)
  const big = mm(4.6 * k), mid = mm(2.9 * k), small = mm(2.4 * k)
  g.fillText(fit('CoolerCo', 800, big), x, y); y += big + mm(0.5 * k)
  g.fillText(fit('Scan to report a fault,', 700, mid), x, y); y += mid + mm(0.2)
  g.fillText(fit('collection or new cooler', 700, mid), x, y); y += mid + mm(0.6 * k)
  g.fillText(fit(name, 400, small), x, y); y += small + mm(0.2)
  if (k > 0.9 && code) g.fillText(fit(code, 400, small), x, y)
  return new Promise(res => c.toBlob(res, 'image/png'))
}
export async function printStoreSticker(store, { direct = !isIphone(), tape = getTape(), copies = 1 } = {}) {
  const blob = await storeStickerPng(store, tape)
  if (!direct) return shareOrDownload(blob, `store-qr-${store.code || 'link'}.png`)
  return printDirect(Array.from({ length: Math.max(1, copies) }, () => blob), tape, tapeOf(tape).store)
}

// 🧊 Cooler sticker (script 065): QR = /k/<token> → the store the cooler stands at NOW, cooler already chosen.
// Printed next to (not instead of) the barcode label. Text: CoolerCo · scan to report a fault · cooler no.
export async function coolerStickerPng({ url, barcode, model }, tape) {
  const T = tapeOf(tape), H = mm(T.print), W = mm(T.store), k = T.print / 18
  const QR = await import('qrcode')
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H)
  const qr = document.createElement('canvas')
  await QR.toCanvas(qr, String(url), { errorCorrectionLevel: 'M', margin: 0, width: H, color: { dark: '#000', light: '#fff' } })
  g.drawImage(qr, 0, 0, H, H)
  const x = H + mm(2.2), maxW = W - x - mm(0.8)
  const fit = (t, weight, size) => {
    g.font = `${weight} ${size}px Arial, Helvetica, sans-serif`
    let s = String(t || '')
    while (g.measureText(s).width > maxW && s.length > 4) s = s.slice(0, -2)
    return s === String(t || '') ? s : s + '…'
  }
  g.fillStyle = '#000'; g.textBaseline = 'top'
  let y = mm(0.3)
  const big = mm(4.6 * k), mid = mm(2.9 * k), small = mm(2.4 * k)
  g.fillText(fit('CoolerCo', 800, big), x, y); y += big + mm(0.5 * k)
  g.fillText(fit('Scan to report a fault', 700, mid), x, y); y += mid + mm(0.2)
  g.fillText(fit('with this cooler', 700, mid), x, y); y += mid + mm(0.6 * k)
  g.fillText(fit(`Cooler ${barcode || ''}`, 400, small), x, y); y += small + mm(0.2)
  if (k > 0.9 && model) g.fillText(fit(model, 400, small), x, y)
  return new Promise(res => c.toBlob(res, 'image/png'))
}
// items: [{ asset, barcode, model }] of ONE client. Gets (or makes) each cooler's token, then prints / shares.
export async function printCoolerStickers(client, items, { direct = !isIphone(), tape = getTape() } = {}) {
  const { supabase } = await import('./supabase')
  const { data, error } = await supabase.rpc('coolerco_cooler_tags_for', { p_client: client || 'MAGNUM', p_assets: items.map(i => i.asset), p_printed: true })
  if (error) throw new Error(/coolerco_cooler_tags_for/.test(error.message) ? 'Cooler stickers need database script 065.' : error.message)
  const tok = Object.fromEntries((data || []).map(r => [r.asset, r.token]))
  const blobs = await Promise.all(items.filter(i => tok[i.asset]).map(i =>
    coolerStickerPng({ url: `${window.location.origin}/k/${tok[i.asset]}`, barcode: i.barcode || i.asset, model: i.model }, tape)))
  if (!blobs.length) throw new Error('No sticker could be made.')
  if (!direct) return shareOrDownload(blobs[0], `cooler-${items[0].barcode || items[0].asset}.png`)
  return printDirect(blobs, tape, tapeOf(tape).store)
}

// P-touch Editor database file (CSV, UTF-8 with BOM so Excel and P-touch read it cleanly)
export function ptouchCsv(rows, name) {
  const cols = ['Barcode', 'LocalCode', 'Model', 'Warehouse', 'Bay', 'Area']
  const esc = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const body = rows.map(r => [r.bar_code, r.local_code, r.product_variant || r.product_base, `${r.warehouse}${r.ws ? ' WS' : ' WH'}`, r.bay, r.last_area].map(esc).join(','))
  const blob = new Blob(['﻿' + [cols.join(','), ...body].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

// Was this code typed by a person, or fed in by a hand scanner? Scanners "type" a whole code in well under half a second.
export function entryTimer() {
  let first = 0
  return {
    onChange(v) { if (!v) first = 0; else if (!first) first = performance.now() },
    wasScanner(v) { const fast = first && v.length >= 6 && performance.now() - first < 400; first = 0; return !!fast },
  }
}

// Does this lookup mean the cooler has no readable label? (Wanda: real labels start with "11")
//  matchedBy = which assets_live field matched; how = 'camera' | 'scanner' | 'typed'
export function labelNeed(asset, matchedBy, how) {
  if (!asset?.bar_code) return null
  const viaBarcode = matchedBy === 'bar_code' || (matchedBy === 'name' && how !== 'typed')
  if (viaBarcode && how !== 'typed') return null // the label scanned → it is there
  return asset.bar_code.startsWith('11') ? 'lost' : 'never_labelled'
}
export const REASON_LABEL = { never_labelled: 'Never labelled', lost: 'Label lost / unreadable', damaged: 'Damaged', wrong_label: 'Wrong label' }
