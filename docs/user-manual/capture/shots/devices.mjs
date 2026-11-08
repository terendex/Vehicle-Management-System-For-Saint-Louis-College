// Device versions of the vehicle owner's screens: each figure captured as a
// desktop monitor, a laptop and a cellphone actually show it, so the manual can
// show the layout adapting to the screen.
//
//     node devices.mjs [filter...]        -> raw-devices/<figure>/<device>-<n>.png + meta.json
//     node device-frames.mjs <outDir>     -> the framed, annotated pictures
//
// Every figure reuses its desktop definition in shots.mjs: the same steps and
// the same numbered callouts, re-measured on each screen size. A screen shows
// only what fits in the browser window, so when a callout lies below the fold
// the page is scrolled to it and captured again; each device then gets as many
// screens as it needs to show every callout once.
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE, login, settle } from './lib.mjs'
import { SHOTS } from './shots.mjs'

export const DEVICES = [
  { key: 'monitor', label: 'Monitor', size: '1920 × 1080', viewport: { width: 1920, height: 1080 }, dpr: 1.5 },
  { key: 'laptop', label: 'Laptop', size: '1366 × 768', viewport: { width: 1366, height: 768 }, dpr: 2 },
  // 844 points of phone screen less the 44-point status bar the frame draws.
  { key: 'phone', label: 'Cellphone', size: '390 × 844', viewport: { width: 390, height: 800 }, dpr: 3, phone: true },
]

// The vehicle owner's whole journey, in the order the manual tells it.
export const OWNER_FIGURES = [
  '01-getting-started--01-login-page',
  '01-getting-started--02-two-factor-code',
  '01-getting-started--03-forgot-password',
  '01-getting-started--04-privacy-consent',
  '01-getting-started--05-application-form',
  '01-getting-started--05b-student-application-form',
  '01-getting-started--05c-payment',
  '04-vehicle-owner--01-portal-overview',
  '04-vehicle-owner--02-portal-violations-parking',
  '04-vehicle-owner--03-security-two-factor',
]

const MAX_SCREENS = 4

async function boxOf(page, target) {
  const locs = [].concat(await target(page))
  let r = null
  for (const l of locs) {
    if (!l) continue
    const b = typeof l.first === 'function'
      ? await l.first().boundingBox({ timeout: 4000 }).catch(() => null)
      : await l.boundingBox().catch(() => null)
    if (!b || b.width < 1 || b.height < 1) continue
    r = r ? {
      x: Math.min(r.x, b.x), y: Math.min(r.y, b.y),
      w: Math.max(r.x + r.w, b.x + b.width) - Math.min(r.x, b.x),
      h: Math.max(r.y + r.h, b.y + b.height) - Math.min(r.y, b.y),
    } : { x: b.x, y: b.y, w: b.width, h: b.height }
  }
  return r
}

async function firstHandle(page, target) {
  for (const l of [].concat(await target(page))) {
    if (!l) continue
    const h = typeof l.first === 'function' ? await l.first().elementHandle({ timeout: 3000 }).catch(() => null) : l
    if (h) return h
  }
  return null
}

// Scroll whatever actually scrolls this element (the page, or a modal's own
// body) so the element's top sits just under any sticky header.
async function scrollTo(page, target, rectTop, pad) {
  const h = await firstHandle(page, target)
  if (!h) return false
  return h.evaluate((el, { rectTop, pad }) => {
    const scrollable = (e) => {
      const cs = getComputedStyle(e)
      return /(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 2
    }
    let sc = el.parentElement
    while (sc && sc !== document.body && sc !== document.documentElement && !scrollable(sc)) sc = sc.parentElement
    const pageScroll = !sc || sc === document.body || sc === document.documentElement
    if (pageScroll) sc = document.scrollingElement
    const top = pageScroll ? 0 : sc.getBoundingClientRect().top
    let header = 0
    if (pageScroll) {
      for (const e of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(e)
        if (cs.position !== 'sticky' && cs.position !== 'fixed') continue
        const r = e.getBoundingClientRect()
        if (r.top <= 1 && r.height > 0 && r.height < 160 && r.width > innerWidth * 0.5) header = Math.max(header, r.bottom)
      }
    }
    const before = sc.scrollTop
    sc.scrollTop = before + (rectTop - top - header - pad)
    return sc.scrollTop !== before
  }, { rectTop, pad })
}

const visibleFraction = (b, V) => {
  const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y)
  const x1 = Math.min(V.width, b.x + b.w), y1 = Math.min(V.height, b.y + b.h)
  if (x1 <= x0 || y1 <= y0) return 0
  return ((x1 - x0) * (y1 - y0)) / (b.w * b.h)
}

const clipBox = (b, V) => {
  const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y)
  const x1 = Math.min(V.width, b.x + b.w), y1 = Math.min(V.height, b.y + b.h)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

// Two-factor refuses a replayed timestep, and lib.totp() moves to the NEXT
// step rather than wait, which the server rejects a few logins in. Waiting for
// a fresh step keeps every login on the current one.
let lastLoginStep = -1
async function freshLogin(page, who) {
  if (who === 'owner' || who === 'admin') {
    while (Math.floor(Date.now() / 30000) <= lastLoginStep) await new Promise((r) => setTimeout(r, 500))
    lastLoginStep = Math.floor(Date.now() / 30000)
  }
  await login(page, who)
}

async function main(only) {
  const browser = await chromium.launch()
  const contextFor = (dev) => browser.newContext(dev.phone
    ? { viewport: dev.viewport, deviceScaleFactor: dev.dpr, isMobile: true, hasTouch: true }
    : { viewport: dev.viewport, deviceScaleFactor: dev.dpr })
  const ownerSessions = {}

  for (const dev of DEVICES) {
    for (const id of OWNER_FIGURES) {
      if (only.length && !only.some((o) => id.includes(o) || dev.key === o)) continue
      const shot = SHOTS.find((s) => s.id === id)
      const outDir = path.join('raw-devices', id)
      fs.mkdirSync(outDir, { recursive: true })
      for (const f of fs.readdirSync(outDir)) if (f.startsWith(dev.key + '-')) fs.rmSync(path.join(outDir, f))
      let page, ctx = null
      try {
        if (shot.who && !shot.fresh && !shot.routes) {
          if (!ownerSessions[dev.key]) {
            const c = await contextFor(dev)
            const p = await c.newPage()
            await freshLogin(p, shot.who)
            ownerSessions[dev.key] = p
          }
          page = ownerSessions[dev.key]
        } else {
          ctx = await contextFor(dev)
          page = await ctx.newPage()
          if (shot.who) await freshLogin(page, shot.who)
        }
        if (shot.path) await page.goto(BASE + shot.path)
        await settle(page, 1200)
        for (let i = 0; i < 3; i++) {
          const ok = page.getByRole('button', { name: 'OK', exact: true })
          if (!(await ok.isVisible().catch(() => false))) break
          await ok.click(); await page.waitForTimeout(400)
        }
        if (shot.prepare) await shot.prepare(page)
        await settle(page, shot.wait ?? 1800)
        await page.addStyleTag({ content: '*{caret-color:transparent!important}' }).catch(() => {})
        if (!dev.phone) await page.mouse.move(dev.viewport.width - 2, dev.viewport.height - 2)

        const V = dev.viewport
        const pad = dev.phone ? 14 : 24
        const marks = shot.marks || []
        const done = new Set()
        const missing = new Set()
        const screens = []
        // Attempt 0 is the page as it opens; every later one scrolls to the
        // first callout not yet shown.
        for (let s = 0; s <= MAX_SCREENS && screens.length < MAX_SCREENS && done.size + missing.size < marks.length; s++) {
          if (s > 0) {
            const next = marks.find((mk) => !done.has(mk.n) && !missing.has(mk.n))
            const b = await boxOf(page, next.at)
            if (!b) { missing.add(next.n); s--; continue }
            await scrollTo(page, next.at, b.y, pad)
            await page.waitForTimeout(700)
          }
          const here = []
          for (const mk of marks) {
            if (done.has(mk.n) || missing.has(mk.n)) continue
            const b = await boxOf(page, mk.at)
            if (!b) { missing.add(mk.n); continue }
            const f = visibleFraction(b, V)
            // A box taller than the screen can never be wholly on it; count it
            // once most of the screen is that box.
            const tall = b.h > V.height * 0.7 && clipBox(b, V).h > V.height * 0.5
            if (f >= 0.6 || (tall && f > 0)) here.push({ mk, box: clipBox(b, V) })
          }
          // A page that opens above its first callout (the portal's lower
          // half) gets no screen for that opening view: scroll on instead.
          if (!here.length && s === 0) continue
          if (!here.length) {
            // Nothing new fits, which only happens when the scroll could not
            // move far enough: take the next callout as far as it shows.
            const next = marks.find((mk) => !done.has(mk.n) && !missing.has(mk.n))
            const b = next && await boxOf(page, next.at)
            if (b && visibleFraction(b, V) > 0) here.push({ mk: next, box: clipBox(b, V) })
            else if (next) { missing.add(next.n); continue }
          }
          const file = `${dev.key}-${screens.length + 1}.png`
          await page.screenshot({ path: path.join(outDir, file) })
          for (const { mk } of here) done.add(mk.n)
          screens.push({
            file,
            marks: here.filter(({ box }) => box.w >= 8 && box.h >= 8)
              .map(({ mk, box }) => ({ n: mk.n, label: mk.label, box })),
          })
        }
        for (const n of missing) console.log(`  ! ${id} [${dev.key}]: mark ${n} not found`)
        const left = marks.filter((mk) => !done.has(mk.n) && !missing.has(mk.n))
        for (const mk of left) console.log(`  ! ${id} [${dev.key}]: mark ${mk.n} "${mk.label}" not reached in ${MAX_SCREENS} screens`)
        fs.writeFileSync(path.join(outDir, `${dev.key}.json`), JSON.stringify({
          id, title: shot.title, device: dev.key, viewport: V, dpr: dev.dpr, screens,
        }, null, 2))
        console.log('ok', id, dev.key, `${screens.length} screen(s), ${done.size}/${marks.length} marks`)
        if (shot.after) await shot.after(page)
      } catch (e) {
        console.log('FAIL', id, dev.key, e.message.split('\n')[0])
      } finally {
        if (ctx) await ctx.close()
      }
    }
  }
  await browser.close()
}

// Only run the capture when executed, so device-frames.mjs can import DEVICES.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
