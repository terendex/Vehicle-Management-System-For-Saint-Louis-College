// Draws each device capture from devices.mjs inside a monitor, laptop or phone
// frame, with the manual's orange numbered callouts on the screen.
//
//     node device-frames.mjs ../../images/device-versions [filter...]
//
// Output, per figure (<group>/<file> as in images/):
//     <file>--monitor-<n>.png   one picture per monitor screen
//     <file>--laptop-<n>.png    one picture per laptop screen
//     <file>--phone-<n>.png     phones side by side, at most three to a row
//     <file>--devices.json      what was written, for the Word build
//
// The frames are drawn, not photographs, and carry no brand. Callouts are sized
// for the printed page rather than for the screen, so a badge on a 1920-pixel
// monitor prints the same size as one on a 390-pixel phone.
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { DEVICES, OWNER_FIGURES } from './devices.mjs'

const OUT_ROOT = process.argv[2]
const only = process.argv.slice(3)
if (!OUT_ROOT) throw new Error('usage: node device-frames.mjs <outRoot> [filter...]')

const ACCENT = '#E8590C'
const PHONES_PER_ROW = 3

// Printed width of each picture in the Word document, in inches. The callout
// sizes are worked out from these so every badge prints about 0.15" across.
const PRINT = { monitor: 6.0, laptop: 6.0, phone: { 1: 2.6, 2: 5.2, 3: 6.0 } }
const BADGE_IN = 0.155, STROKE_IN = 0.014, PAD_IN = 0.025

// Output pixels per CSS pixel: about 400 dpi at the printed size, and never
// more than the capture itself holds.
const OUT_DPR = { monitor: 1.25, laptop: 1.5, phone: 2.5 }

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// Same corner-picking as compose.mjs: first corner clear of earlier badges.
function placeBadges(marks, W, H, R) {
  const placed = []
  for (const mk of marks) {
    const b = mk.box
    const at = {
      tl: [b.x, b.y], tr: [b.x + b.w, b.y], bl: [b.x, b.y + b.h], br: [b.x + b.w, b.y + b.h],
      l: [b.x, b.y + b.h / 2], r: [b.x + b.w, b.y + b.h / 2], t: [b.x + b.w / 2, b.y], b: [b.x + b.w / 2, b.y + b.h],
    }
    let best = null
    for (const k of ['tl', 'tr', 'bl', 'br', 'l', 'r', 't', 'b']) {
      let [cx, cy] = at[k]
      cx = Math.min(Math.max(cx, R + 2), W - R - 2)
      cy = Math.min(Math.max(cy, R + 2), H - R - 2)
      const clear = placed.every((q) => Math.hypot(q.cx - cx, q.cy - cy) > R * 2.3)
      if (clear) { best = { cx, cy }; break }
      if (!best) best = { cx, cy }
    }
    placed.push(best)
    mk.badgePos = best
  }
}

// The screen contents: the capture plus its boxes and badges, in CSS pixels of
// the browser window that was captured.
function screenHtml(screen, imgB64, V, ppi) {
  const R = Math.round(BADGE_IN * ppi / 2)
  const stroke = Math.max(2, +(STROKE_IN * ppi).toFixed(1))
  const pad = Math.round(PAD_IN * ppi)
  const marks = screen.marks.map((mk) => {
    const x0 = Math.max(stroke / 2, mk.box.x - pad), y0 = Math.max(stroke / 2, mk.box.y - pad)
    const x1 = Math.min(V.width - stroke / 2, mk.box.x + mk.box.w + pad), y1 = Math.min(V.height - stroke / 2, mk.box.y + mk.box.h + pad)
    return { ...mk, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }
  })
  placeBadges(marks, V.width, V.height, R)
  const boxes = marks.map((mk) => `<div class="box" style="left:${mk.box.x}px;top:${mk.box.y}px;width:${mk.box.w}px;height:${mk.box.h}px;` +
    `border-width:${stroke}px;border-radius:${Math.round(R * 0.55)}px;box-shadow:0 0 0 ${stroke * 0.7}px rgba(255,255,255,.92)"></div>`).join('')
  const badges = marks.map((mk) => `<div class="badge" style="left:${mk.badgePos.cx - R}px;top:${mk.badgePos.cy - R}px;` +
    `width:${R * 2}px;height:${R * 2}px;font-size:${Math.round(R * 1.05)}px;box-shadow:0 0 0 ${Math.max(1.5, R * 0.16)}px #fff,0 ${R * 0.12}px ${R * 0.4}px rgba(0,0,0,.35)">${mk.n}</div>`).join('')
  return `<div class="web" style="width:${V.width}px;height:${V.height}px">
    <img src="data:image/png;base64,${imgB64}" style="width:${V.width}px;height:${V.height}px">${boxes}${badges}</div>`
}

const STATUS_ICONS = `
  <svg width="74" height="16" viewBox="0 0 74 16" fill="#0f2233">
    <rect x="0" y="10" width="3.6" height="5" rx="1"/><rect x="5.4" y="7" width="3.6" height="8" rx="1"/>
    <rect x="10.8" y="4" width="3.6" height="11" rx="1"/><rect x="16.2" y="1" width="3.6" height="14" rx="1"/>
    <path d="M33 4.2c3.1 0 5.9 1.2 8 3.2l-1.6 1.7A9.3 9.3 0 0 0 33 6.5a9.3 9.3 0 0 0-6.4 2.6L25 7.4c2.1-2 4.9-3.2 8-3.2zm0 4.4c1.9 0 3.6.7 4.9 1.9L33 15.2l-4.9-4.7A7 7 0 0 1 33 8.6z"/>
    <rect x="47" y="2.5" width="23" height="11" rx="3" fill="none" stroke="#0f2233" stroke-width="1.4" opacity=".55"/>
    <rect x="49" y="4.5" width="16" height="7" rx="1.6"/><rect x="71" y="6" width="2" height="4" rx="1" opacity=".55"/>
  </svg>`

function deviceHtml(kind, inner, extra = {}) {
  if (kind === 'monitor') {
    return `<div class="monitor"><div class="mon-body"><div class="mon-screen">${inner}</div>
      <div class="mon-chin"><span></span></div></div><div class="mon-neck"></div><div class="mon-foot"></div></div>`
  }
  if (kind === 'laptop') {
    return `<div class="laptop"><div class="lap-lid"><div class="lap-cam"></div><div class="lap-screen">${inner}</div></div>
      <div class="lap-deck"><div class="lap-notch"></div></div></div>`
  }
  return `<div class="phone-wrap"><div class="phone"><div class="ph-btn ph-power"></div><div class="ph-btn ph-vol"></div>
    <div class="ph-screen"><div class="ph-status"><span class="ph-time">9:41</span><span class="ph-cam"></span>${STATUS_ICONS}</div>${inner}</div></div>
    ${extra.label ? `<div class="ph-label">${esc(extra.label)}</div>` : ''}</div>`
}

const CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: #fff; font-family: 'Segoe UI', Inter, system-ui, sans-serif; }
.stage { display: inline-flex; align-items: flex-start; gap: 70px; padding: 26px 30px 34px; background: #fff; }
.web { position: relative; overflow: hidden; background: #fff; }
.web img { position: absolute; left: 0; top: 0; }
.box { position: absolute; border-style: solid; border-color: ${ACCENT}; }
.badge { position: absolute; display: flex; align-items: center; justify-content: center; border-radius: 50%;
         background: ${ACCENT}; color: #fff; font-weight: 800; line-height: 1; }

.monitor { display: flex; flex-direction: column; align-items: center; }
.mon-body { padding: 26px 26px 0; border-radius: 22px; background: linear-gradient(#2b2e34, #17191d);
            box-shadow: 0 0 0 2px #0c0d0f, 0 24px 50px rgba(15,34,51,.22); }
.mon-screen { border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px #000; }
.mon-chin { height: 62px; display: flex; align-items: center; justify-content: center; }
.mon-chin span { width: 11px; height: 11px; border-radius: 50%; background: #3d424a; box-shadow: inset 0 1px 1px rgba(255,255,255,.15); }
.mon-neck { width: 300px; height: 150px; background: linear-gradient(90deg, #a9aeb6, #e9ecef 45%, #c2c7ce 70%, #a3a8b0);
            clip-path: polygon(15% 0, 85% 0, 100% 100%, 0 100%); }
.mon-foot { width: 660px; height: 30px; border-radius: 8px 8px 18px 18px; background: linear-gradient(#e7e9ec, #b3b8bf);
            box-shadow: 0 12px 22px rgba(15,34,51,.2); }

.laptop { display: flex; flex-direction: column; align-items: center; }
.lap-lid { position: relative; padding: 32px 26px 36px; border-radius: 26px 26px 8px 8px; background: #121316;
           border: 3px solid #34373d; box-shadow: 0 18px 40px rgba(15,34,51,.18); }
.lap-cam { position: absolute; top: 12px; left: 50%; width: 9px; height: 9px; margin-left: -4.5px; border-radius: 50%;
           background: #2a2e35; box-shadow: inset 0 0 0 2px #1d2026; }
.lap-screen { overflow: hidden; box-shadow: 0 0 0 1px #000; }
.lap-deck { position: relative; width: ${Math.round((1366 + 52 + 6) * 1.15)}px; height: 32px; border-radius: 3px 3px 26px 26px / 3px 3px 18px 18px;
            background: linear-gradient(#e3e6ea, #c3c8ce 45%, #9ea3ab); box-shadow: 0 14px 26px rgba(15,34,51,.22); }
.lap-notch { position: absolute; left: 50%; top: 0; width: 230px; margin-left: -115px; height: 12px;
             border-radius: 0 0 14px 14px; background: linear-gradient(#a7acb4, #cdd1d6); }

.phone-wrap { display: flex; flex-direction: column; align-items: center; }
.phone { position: relative; padding: 13px; border-radius: 60px; background: #16171a;
         box-shadow: 0 0 0 3px #4b4f56, 0 0 0 6px #1c1d20, 0 20px 40px rgba(15,34,51,.25); }
.ph-btn { position: absolute; width: 6px; border-radius: 3px; background: #3b3e44; }
.ph-power { right: -10px; top: 190px; height: 92px; }
.ph-vol { left: -10px; top: 160px; height: 130px; }
.ph-screen { width: 390px; border-radius: 47px; overflow: hidden; background: #fff; }
.ph-status { position: relative; height: 44px; display: flex; align-items: center; justify-content: space-between;
             padding: 0 26px 0 34px; background: #fff; border-bottom: 1px solid #eef1f4; }
.ph-time { font-size: 16px; font-weight: 700; color: #0f2233; letter-spacing: .01em; }
.ph-cam { position: absolute; left: 50%; top: 13px; width: 17px; height: 17px; margin-left: -8.5px; border-radius: 50%;
          background: #0b0c0e; box-shadow: inset 0 0 0 3px #1d1f24; }
.ph-label { margin-top: 26px; font-size: 21px; font-weight: 600; color: #4a5d6e; letter-spacing: .02em; }
`

// Screen pixels per printed inch, from the frame geometry above.
const FRAME_W = { monitor: 1920 + 52, laptop: (1366 + 52 + 6) * 1.15, phone: 390 + 26 }

const browser = await chromium.launch()
const pages = {}
async function pageFor(dpr) {
  if (!pages[dpr]) pages[dpr] = await (await browser.newContext({ viewport: { width: 900, height: 600 }, deviceScaleFactor: dpr })).newPage()
  return pages[dpr]
}

async function render(html, dpr, outFile) {
  const page = await pageFor(dpr)
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${html}</body></html>`)
  await page.waitForFunction(() => [...document.images].every((i) => i.complete))
  const el = await page.$('.stage')
  const bb = await el.boundingBox()
  await page.setViewportSize({ width: Math.ceil(bb.width) + 4, height: Math.ceil(bb.height) + 4 })
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  await el.screenshot({ path: outFile })
  console.log('  ', path.relative(OUT_ROOT, outFile))
}

for (const id of OWNER_FIGURES) {
  if (only.length && !only.some((o) => id.includes(o))) continue
  const [group, file] = id.split('--')
  const inDir = path.join('raw-devices', id)
  const written = { id, group, file, devices: {} }
  console.log(id)
  for (const dev of DEVICES) {
    const metaFile = path.join(inDir, `${dev.key}.json`)
    if (!fs.existsSync(metaFile)) { console.log(`  ! no ${dev.key} capture`); continue }
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    const V = meta.viewport
    const img = (s) => fs.readFileSync(path.join(inDir, s.file)).toString('base64')
    const outs = []
    if (dev.key !== 'phone') {
      const ppi = (FRAME_W[dev.key] + 60) / PRINT[dev.key]   // stage width / printed width
      meta.screens.forEach((s, i) => outs.push({ s, i }))
      for (const { s, i } of outs) {
        const name = `${file}--${dev.key}-${i + 1}.png`
        await render(`<div class="stage">${deviceHtml(dev.key, screenHtml(s, img(s), V, ppi))}</div>`,
          OUT_DPR[dev.key], path.join(OUT_ROOT, group, name))
        s.out = `${group}/${name}`
      }
      written.devices[dev.key] = { size: dev.size, label: dev.label, pictures: meta.screens.map((s, i) => ({ out: s.out, screen: i + 1, of: meta.screens.length, marks: s.marks.map((m) => m.n) })) }
    } else {
      const n = meta.screens.length
      // Four screens go two and two; three or fewer share one row.
      const rows = n <= PHONES_PER_ROW ? [meta.screens] : [meta.screens.slice(0, Math.ceil(n / 2)), meta.screens.slice(Math.ceil(n / 2))]
      const pictures = []
      let k = 0
      for (const [r, row] of rows.entries()) {
        const printW = PRINT.phone[row.length]
        const stageW = row.length * FRAME_W.phone + (row.length - 1) * 70 + 60
        const ppi = stageW / printW
        const phones = row.map((s) => {
          k += 1
          return deviceHtml('phone', screenHtml(s, img(s), V, ppi), { label: n > 1 ? `Screen ${k}` : '' })
        }).join('')
        const name = `${file}--phone-${r + 1}.png`
        await render(`<div class="stage">${phones}</div>`, OUT_DPR.phone, path.join(OUT_ROOT, group, name))
        pictures.push({ out: `${group}/${name}`, phones: row.length, printWidth: printW, marks: row.flatMap((s) => s.marks.map((m) => m.n)) })
      }
      written.devices.phone = { size: dev.size, label: dev.label, screens: n, pictures }
    }
  }
  fs.writeFileSync(path.join(OUT_ROOT, group, `${file}--devices.json`), JSON.stringify(written, null, 2))
}
await browser.close()
