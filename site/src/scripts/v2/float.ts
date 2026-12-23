/*
  The floating bar section's bar, which the visitor moves
  (components/v2/FloatSection.astro).

  The rules are the app's (bar-place.ts on the v2 branch), worked in its own
  px: the window is read as the app would see it, a 1280 px wide one (600 on
  a phone), so the margins, the snap and the home gap are the app's at the
  mock's scale.
    - Dragged by the background, from 4 px; a press on a button, the seekbar
      or the volume is theirs and does not drag.
    - Held 10 px inside the window and under the title bar.
    - Taken to the middle line and to the home gap (10 px over the bottom)
      within 8 px; a guide shows which, standing in for the app's tick.
    - Kept as shares of the free travel, not of the window, so a bar put
      against an edge stays there when the window changes size; near the
      bottom (under 48 px) its gap is kept in px instead.
    - A double click on the background puts it back. From the keyboard the
      arrows move it, Home or Escape puts it back.
  The place is not kept across visits: it is a demonstration.

  Once, as the section comes into view, the bar shows that it moves: up and
  to the side and back. Not under reduced motion, and not after the visitor
  has touched it.

  The glass follows by `lens:move` (lens.ts), sent after each place is
  written, so the lens is laid over the bar's new box in the same frame.
*/

const MARGIN = 10
const HOME_GAP = 10
const DOCK = 48
const SNAP = 8
/* A drag starts this many CSS px from the press, in the visitor's own pixels. */
const DRAG_FROM = 4
/* A keypress moves the bar this many of the app's px; with Shift, four times as far. */
const STEP = 16

interface Pos { x: number; gap: number | null; y: number }
interface Win { w: number; h: number; top: number }
interface Placed { left: number; bottom: number }

const HOME: Pos = { x: 0.5, gap: HOME_GAP, y: 1 }

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))
const share = (v: number) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0.5)

function travel(win: Win, bw: number, bh: number) {
  return { x: win.w - bw - 2 * MARGIN, y: win.h - win.top - bh - 2 * MARGIN }
}

/* Where a kept place puts the bar in this window. */
function place(pos: Pos, win: Win, bw: number, bh: number): Placed {
  const free = travel(win, bw, bh)
  const left = free.x > 0 ? MARGIN + share(pos.x) * free.x : (win.w - bw) / 2
  const maxBottom = win.h - win.top - MARGIN - bh
  const bottom = pos.gap !== null ? pos.gap : win.h - (win.top + MARGIN + share(pos.y) * Math.max(0, free.y)) - bh
  return { left, bottom: clamp(bottom, MARGIN, maxBottom) }
}

/* The place a pointer (or a key) has the bar at: held inside, snapped, and turned into what is kept. */
function fromDrag(left: number, bottom: number, win: Win, bw: number, bh: number) {
  const free = travel(win, bw, bh)
  let l = clamp(left, MARGIN, win.w - MARGIN - bw)
  const middle = (win.w - bw) / 2
  const centered = Math.abs(l - middle) <= SNAP || free.x <= 0
  if (centered) l = middle
  let b = clamp(bottom, MARGIN, win.h - win.top - MARGIN - bh)
  const atGap = Math.abs(b - HOME_GAP) <= SNAP
  if (atGap) b = HOME_GAP
  const x = centered ? 0.5 : (l - MARGIN) / free.x
  const pos: Pos = b < DOCK
    ? { x, gap: Math.round(b), y: 1 }
    : { x, gap: null, y: free.y > 0 ? share((win.h - b - bh - win.top - MARGIN) / free.y) : 1 }
  return { pos, placed: { left: l, bottom: b }, snaps: { x: centered && free.x > 0, y: atGap } }
}

const easeOut = (p: number) => 1 - (1 - p) ** 3
const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2)

export function initFloat() {
  const gp = document.querySelector<HTMLElement>('#float-player')
  const osc = gp?.querySelector<HTMLElement>('.gp-osc')
  const top = gp?.querySelector<HTMLElement>('.gp-top')
  if (!gp || !osc || !top) return
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

  /* The window and the bar in the app's px, and how many CSS px one of them is. */
  let u = 1
  let win: Win = { w: 1280, h: 720, top: 0 }
  let bw = 560
  let bh = 92
  const measure = () => {
    u = (parseFloat(getComputedStyle(osc).fontSize) || 13) / 13
    win = { w: gp.clientWidth / u, h: gp.clientHeight / u, top: top.offsetHeight / u }
    bw = osc.offsetWidth / u
    bh = osc.offsetHeight / u
    gp.style.setProperty('--top', `${top.offsetHeight}px`)
    gp.style.setProperty('--home', `${HOME_GAP * u}px`)
  }

  let pos: Pos = HOME
  let hintTimer = 0
  let hinting = false
  /* Where the bar is drawn while a drag, a glide or the hint has it, instead of the kept place. */
  let live: Placed | null = null
  let touched = false

  /* Writes the place as offsets from home, which is where the stylesheet puts the bar. */
  const render = () => {
    const p = live ?? place(pos, win, bw, bh)
    const home = { left: (win.w - bw) / 2, bottom: HOME_GAP }
    osc.style.setProperty('--dx', `${((p.left - home.left) * u).toFixed(2)}px`)
    osc.style.setProperty('--dy', `${((home.bottom - p.bottom) * u).toFixed(2)}px`)
    gp.dispatchEvent(new Event('lens:move'))
  }
  let frame = 0
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; render() })
  }

  let guideTimer = 0
  const guides = (s: { x: boolean; y: boolean }, linger = 0) => {
    clearTimeout(guideTimer)
    gp.classList.toggle('snap-x', s.x)
    gp.classList.toggle('snap-y', s.y)
    if (linger && (s.x || s.y)) guideTimer = window.setTimeout(() => guides({ x: false, y: false }), linger)
  }

  /* A move from where the bar is drawn to `to`, frame by frame, the glass with it. */
  let glideFrame = 0
  const stopGlide = () => { cancelAnimationFrame(glideFrame); glideFrame = 0 }
  const glide = (to: Placed, ms: number, ease: (p: number) => number, done?: () => void) => {
    stopGlide()
    const from = live ?? place(pos, win, bw, bh)
    const t0 = performance.now()
    const step = (now: number) => {
      const k = ease(Math.min(1, (now - t0) / ms))
      live = { left: from.left + (to.left - from.left) * k, bottom: from.bottom + (to.bottom - from.bottom) * k }
      render()
      if (k < 1) glideFrame = requestAnimationFrame(step)
      else { glideFrame = 0; done?.() }
    }
    glideFrame = requestAnimationFrame(step)
  }

  const goHome = (animate: boolean) => {
    stopHint()
    pos = HOME
    const to = place(HOME, win, bw, bh)
    const finish = () => { live = null; render(); guides({ x: true, y: true }, 700) }
    if (animate && !reduced) glide(to, 260, easeOut, finish)
    else finish()
  }

  /* ── the pointer ── */
  const onBackground = (e: Event) =>
    !(e.target as Element | null)?.closest('svg, .gp-track, .gp-vol, .gp-speed, .gp-t0, .gp-t1')

  let drag: { id: number; x: number; y: number; from: Placed; moved: boolean; pos: Pos | null } | null = null
  /* A touch screen's double tap, which a finger on a bar that owns its touches may not turn into a dblclick. */
  let lastTap = { t: 0, x: 0, y: 0 }

  osc.addEventListener('pointerdown', (e) => {
    if (drag || !e.isPrimary || e.button !== 0 || !onBackground(e)) return
    touched = true
    stopHint()
    stopGlide()
    measure()
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: live ?? place(pos, win, bw, bh), moved: false, pos: null }
    osc.setPointerCapture(e.pointerId)
  })
  osc.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_FROM) return
      drag.moved = true
      gp.classList.add('is-dragging')
    }
    const r = fromDrag(drag.from.left + dx / u, drag.from.bottom - dy / u, win, bw, bh)
    live = r.placed
    drag.pos = r.pos
    guides(r.snaps)
    schedule()
  })
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const done = drag
    drag = null
    gp.classList.remove('is-dragging')
    guides({ x: false, y: false })
    if (done.moved && done.pos && e.type === 'pointerup') pos = done.pos
    live = null
    schedule()
    if (!done.moved && e.type === 'pointerup' && e.pointerType === 'touch') {
      const now = performance.now()
      const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24
      if (now - lastTap.t < 350 && near) { lastTap.t = 0; goHome(true) }
      else lastTap = { t: now, x: e.clientX, y: e.clientY }
    }
  }
  osc.addEventListener('pointerup', release)
  osc.addEventListener('pointercancel', release)
  osc.addEventListener('dblclick', (e) => { if (onBackground(e)) goHome(true) })

  /* ── the keyboard ── */
  osc.addEventListener('keydown', (e) => {
    const k = e.key
    if (k === 'Home' || k === 'Escape') {
      if (k === 'Escape' && pos === HOME && !live) return
      e.preventDefault()
      touched = true
      goHome(true)
      return
    }
    const d = (e.shiftKey ? 4 : 1) * STEP
    const move = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[k]
    if (!move) return
    e.preventDefault()
    touched = true
    stopHint()
    stopGlide()
    measure()
    const from = live ?? place(pos, win, bw, bh)
    const r = fromDrag(from.left + move[0], from.bottom + move[1], win, bw, bh)
    pos = r.pos
    live = null
    guides(r.snaps, 600)
    render()
  })

  /* ── the window changes size: the kept place, held in the new one ── */
  new ResizeObserver(() => { measure(); if (!drag && !glideFrame && !hinting) live = null; render() }).observe(gp)
  measure()
  render()

  /* ── the hint, once ── */
  function stopHint() {
    clearTimeout(hintTimer)
    if (hinting) { hinting = false; stopGlide(); live = null }
  }
  if (reduced) return
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((en) => en.isIntersecting)) return
    io.disconnect()
    hintTimer = window.setTimeout(() => {
      if (touched) return
      hinting = true
      measure()
      const home = place(HOME, win, bw, bh)
      // Up and to the side by a share of the room it has, so a phone's narrow window gets a smaller hint.
      const free = travel(win, bw, bh)
      const away = { left: home.left + Math.min(110, free.x * 0.3), bottom: home.bottom + Math.min(90, free.y * 0.3) }
      glide(away, 750, easeInOut, () => {
        hintTimer = window.setTimeout(() => {
          glide(home, 650, easeInOut, () => {
            hinting = false
            live = null
            render()
            guides({ x: true, y: true }, 600)
          })
        }, 280)
      })
    }, 450)
  }, { threshold: 0.6 })
  io.observe(gp)
}
