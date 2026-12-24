/*
  The mini player section (components/v2/MiniSection.astro): one loop of three
  scenes on a drawn desktop, in screen points.

    0 – 5.8 s     the pointer comes onto the mini player and two fingers
                  pinch: it grows to half the screen and back. It touches two
                  edges of the work area, so it grows away from them and its
                  corner stays put (the app's rule: it scales about its center
                  until it meets an edge).
    5.8 – 12.5 s  the pointer rests on the right of the seekbar and the hover
                  preview opens: the frame at that place and, under it, one
                  line with the time and the chapter; it follows the pointer
                  back along the bar to the playhead.
                  The press takes the frame away (the picture is the frame
                  now) and leaves the line, which follows the playhead. The
                  pointer drags along the bar, the playhead under it; then it
                  goes up above the bar and the same sweep moves the playhead
                  by a fraction, the line at the top of the picture saying
                  which (the app's own curve: the pointer's movement up to
                  40 px above the bar, a tenth of it from 120 px).
    12.5 – 18.9 s  the pointer right-clicks, picks Settings…, and the settings
                  open in a large window of their own, its corner tucked under
                  the mini player (which floats on top); the pointer makes a
                  choice in them, the mini player's controls stay asleep, and
                  the settings close again.

  The pointer is one path through the whole loop: every glide starts where
  the last one ended, and it is out of sight only at the loop's seam, where it
  waits at the same point it leaves from.

  Runs only while the section is on screen, at most 60 frames a second; every
  size it needs is measured on a resize, never in the loop.
*/

const P = 18900
const STEPS = [0, 5800, 12500, P]
/* What the settings scene's times are counted from. */
const D = 6200
/* The seekbar is held from the press to the release. */
const HOLD = [8250, 12100] as const
/* Before the press the pointer comes onto the bar here, and the preview opens once it has rested. */
const HOVER = 6500
const PREVIEW = 6720
/* Where the pointer first rests on the bar, as a share of the film: well to
   the right of the playhead, so the preview is seen to be a look ahead and
   not a seek; it comes back to the playhead and presses there. */
const REST_AT = 0.72
/* The chapters' starts, as shares of the film (MiniSection.astro draws the same marks). */
const CHAPTERS = [0, 0.18, 0.41, 0.66, 0.87]
/* The hover preview's frame, in the app's px: its widest, and what the app leaves it room for in a low window. */
const FRAME_W = 184
/* The film: its length in seconds, and where the playhead stands before the drag. */
const LENGTH = 2671
const PLAYED = 727 / LENGTH
/* The app's precise drag in the mini player (precise-seek.ts on the v2 branch), in its own px. */
const PRECISE_START = 40
const PRECISE_FULL = 80
const PRECISE_MIN = 0.1
const factor = (lift: number) => (lift > PRECISE_START ? PRECISE_MIN ** Math.min(1, (lift - PRECISE_START) / PRECISE_FULL) : 1)
/* The drag is integrated once per resize, at this step. */
const DT = 10

/* The screen, in points: a wide one on a desktop, as tall as the stage's shape
   makes it (`sw` and `sh` are set on a resize), a narrower one on a phone,
   where the text and the controls are drawn larger (`k`), and the settings
   window and the menu larger still (`ks`), with fewer rows (MiniSection.astro),
   so a phone can read the window the second step is about. The desktop has no
   menu bar; the Dock is shown, so the work area ends above it. */
const WIDE = { sw: 1440, sh: 900, k: 1.2, ks: 1.2, w0: 500, h0: 281, ox: 0.06 }
/* The text's scale on the page (`u * k`) a desktop's stage keeps, while `k` stays between the two. */
const TEXT = 0.79
const K = [1, 1.25] as const
/* The least a pinch grows the mini player on a desktop's stage. */
const GROW = 1.4
/* The settings window's own size, in its px, when the screen has room for more. */
const SET_W = 890
const SET_H = 684
const NARROW = { sw: 1100, sh: 1000, k: 1.6, ks: 1.9, w0: 460, h0: 259, ox: 0.5 }
/* On a phone the desktop is a third of the page's width, and the mini player
   a third of that: through the seekbar step (2) the view closes in on it, about
   its corner, this many times, so its times, its preview and its hint read. */
const CLOSE_UP = 1.7
/* The same width the stylesheet turns the stage nearly square at. */
const PHONE = matchMedia('(max-width: 640px)')
const MENU = 0 // no menu bar: the owner asked for the desktop without one
const DOCK = 76
const PAD = 20

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
const ease = (u: number) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u) }
const easeOut = (u: number) => { u = clamp(u, 0, 1); return 1 - (1 - u) ** 3 }
/* 0 before a, 1 after b, eased between. */
const win = (t: number, a: number, b: number) => ease((t - a) / (b - a))
/* In over [a, b], out over [c, d]. */
const pulse = (t: number, a: number, b: number, c: number, d: number) => win(t, a, b) * (1 - win(t, c, d))

interface Pt { x: number; y: number }
type Key = [number, Pt]

/* A path through timed points, eased from each to the next; between two keys
   at the same point it rests. */
function along(keys: Key[], t: number): Pt {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const [t1, b] = keys[i]
    if (t <= t1) {
      const [t0, a] = keys[i - 1]
      const e = ease((t - t0) / (t1 - t0 || 1))
      return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }
    }
  }
  return keys[keys.length - 1][1]
}

export function initMini() {
  const sec = document.getElementById('mini')
  const stage = sec?.querySelector<HTMLElement>('.mn2-stage')
  const q = <T extends Element = HTMLElement>(s: string) => stage?.querySelector<T>(s) ?? null
  const screen = q('.mn2-screen'), mini = q('.mn2-win'), ui = q('.mn2-ui'), limit = q('.mn2-limit')
  const tip = q('.mn2-tip'), tipTime = q('.mn2-tip .t'), tipChapter = q('.mn2-tip .c')
  const hint = q('.mn2-hint'), scale = q('.mn2-hint .b'), now = q('.mn2-now'), track = q('.mn2-track')
  const pieces = stage ? [...stage.querySelectorAll<HTMLElement>('.mn2-track b')].map((el) => ({ el, a: Number(el.dataset.a), b: Number(el.dataset.b) })) : []
  const menu = q('.mn2-menu'), go = q('.mn2-menu .go'), set = q('.mn2-set'), ptr = q('.mn2-ptr')
  const close = q('.mn2-lights i')
  const pick = q('.mn2-pick')
  const fingers = stage ? [...stage.querySelectorAll<HTMLElement>('.mn2-finger')] : []
  const steps = sec ? [...sec.querySelectorAll<HTMLElement>('.mn2-steps li')] : []
  if (!sec || !stage || !screen || !mini || !ui || !limit || !menu || !go || !set || !ptr || !tip || !tipTime || !tipChapter || !hint || !scale || !now || !track || !close || !pick || fingers.length < 2) return

  /* What a resize decides: the screen, the scale, and where everything the
     pointer visits is, in points. */
  let S: { sw: number; sh: number; k: number; ks: number; w0: number; h0: number; ox: number } = WIDE
  let u = 1
  let rest: Pt = { x: 0, y: 0 }
  let maxW = 0, maxH = 0, sMax = 1, workB = 0
  let menuW = 0, menuH = 0, goY = 0
  let path: Key[] = [[0, { x: 0, y: 0 }]]
  let menuAt: Pt = { x: 0, y: 0 }
  /* The drag, every DT ms from the press: the playhead's share and the scale it moved at. */
  let drag: { frac: number; f: number }[] = []
  let barAt = (_: Pt) => 0
  let frameW = FRAME_W, barPx = 1
  const chapterWords = tip.dataset.chapter ?? '{n}'
  const fmt = new Intl.NumberFormat(document.documentElement.lang || 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const clockOf = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

  /* The offset of `el` inside `top`, untouched by transforms. */
  const offsetIn = (el: HTMLElement, top: HTMLElement) => {
    let x = 0, y = 0, n: HTMLElement | null = el
    while (n && n !== top) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent as HTMLElement | null }
    return { x, y }
  }

  const measure = () => {
    const w = stage.clientWidth
    if (PHONE.matches) S = NARROW
    else {
      const k = clamp(TEXT * WIDE.sw / w, K[0], K[1])
      const sh = WIDE.sw * stage.clientHeight / w
      /* On a low screen the mini player starts smaller, so that half the
         work area is still a pinch away: at least GROW times its size. */
      const fit = Math.min(1, (sh - DOCK - MENU) / 2 / (WIDE.h0 * GROW))
      S = { ...WIDE, sh, k, ks: k, w0: WIDE.w0 * fit, h0: WIDE.h0 * fit }
    }
    stage.classList.toggle('narrow', PHONE.matches)
    u = w / S.sw
    stage.style.setProperty('--u', String(u))
    stage.style.setProperty('--k', String(S.k))
    stage.style.setProperty('--ks', String(S.ks))

    workB = S.sh - DOCK
    rest = { x: S.sw - PAD - S.w0, y: workB - PAD - S.h0 }
    /* The close-up keeps the mini player's corner where it is. */
    screen.style.transformOrigin = `${(S.sw - PAD) * u}px ${(workB - PAD) * u}px`
    /* Half the work area each way, as the app allows. */
    maxW = S.sw / 2
    maxH = (workB - MENU) / 2
    sMax = Math.min(maxW / S.w0, maxH / S.h0)
    /* The outline is the mini player at its largest, not the half screen it
       is held to: the picture keeps its shape, so only one side reaches the
       half. It stands GAP px outside the window, which would cover it. */
    const GAP = 4
    const bigW = S.w0 * sMax, bigH = S.h0 * sMax
    limit.style.width = `${bigW * u + GAP * 2}px`
    limit.style.height = `${bigH * u + GAP * 2}px`
    limit.style.transform = `translate(${(S.sw - PAD - bigW) * u - GAP}px, ${(workB - PAD - bigH) * u - GAP}px)`

    /* The settings: most of the screen, from near its top-left corner to just
       inside the mini player's, which covers that corner. */
    /* On a desktop it stands beside the mini player, down to the same line,
       so the window is seen whole; on a phone its corner goes under it. */
    const right = rest.x + S.w0 * S.ox, bottom = PHONE.matches ? rest.y + S.h0 * 0.7 : workB - PAD
    const bw = Math.min(right - 26, SET_W * S.ks), bh = Math.min(bottom - MENU - 14, SET_H * S.ks)
    const box = { x: right - bw, y: bottom - bh, w: bw, h: bh }
    /* Too low for the whole page: it begins at the group the pointer works in. */
    stage.classList.toggle('low', !PHONE.matches && bh < 400 * S.ks)
    set.style.left = `${box.x * u}px`
    set.style.top = `${box.y * u}px`
    set.style.width = `${box.w * u}px`
    set.style.height = `${box.h * u}px`
    const inSet = (el: HTMLElement, fx: number, fy: number): Pt => {
      const o = offsetIn(el, set)
      return { x: box.x + (o.x + el.offsetWidth * fx) / u, y: box.y + (o.y + el.offsetHeight * fy) / u }
    }
    const fastPt = inSet(pick, 0.5, 0.55)
    /* The window is closed by its red light. */
    const closePt = inSet(close, 0.5, 0.5)

    menuW = menu.offsetWidth / u
    menuH = menu.offsetHeight / u
    goY = (go.offsetTop + go.offsetHeight / 2) / u

    /* The points the pointer visits. It waits off the windows, high on the
       desktop, at the loop's seam. */
    const park: Pt = { x: S.sw * 0.52, y: S.sh * 0.3 }
    const pinch: Pt = { x: rest.x + S.w0 * 0.55, y: rest.y + S.h0 * 0.5 }
    const at: Pt = { x: rest.x + S.w0 * 0.3, y: rest.y + S.h0 * 0.28 }

    /* The seekbar, in points: 12 px in from the sides and the bottom, 4 px tall. */
    const barL = rest.x + 12 * S.k, barW = S.w0 - 24 * S.k, barY = rest.y + S.h0 - 14 * S.k
    const on = (share: number, lift: number): Pt => ({ x: barL + barW * share, y: barY - lift * S.k })
    /* As high as the pointer goes: under the line at the top of the picture. */
    const up = Math.min(104, S.h0 / S.k - 64)
    const H = HOLD[0]
    const seekKeys: Key[] = [
      [HOVER, on(REST_AT, 0)],
      [HOVER + 380, on(REST_AT, 0)],
      [H - 300, on(PLAYED, 0)],
      [H, on(PLAYED, 0)],
      [H + 700, on(0.5, 0)],
      [H + 900, on(0.5, 0)],
      [H + 1600, on(0.56, up)],
      [H + 2500, on(0.2, up)],
      [H + 3400, on(0.47, up - 4)],
      [HOLD[1], on(0.47, up - 4)],
    ]
    barAt = (p: Pt) => clamp((p.x - barL) / barW, 0, 1)
    /* The preview's frame, as wide as the window leaves room for over the bar. */
    const inner = S.h0 / S.k, across = S.w0 / S.k - 24
    frameW = clamp((inner - 85) * 16 / 9, 48, FRAME_W)
    tip.style.setProperty('--frame-w', String(frameW))
    barPx = across
    /* The app's drag: relative from the press, each move scaled by how high the pointer is. */
    drag = []
    /* The press is at the playhead, so nothing jumps under it. */
    let frac = PLAYED, lastX = on(PLAYED, 0).x
    for (let t = HOLD[0]; t <= HOLD[1]; t += DT) {
      const p = along(seekKeys, t)
      const f = factor((barY - p.y) / S.k)
      frac = clamp(frac + ((p.x - lastX) / barW) * f, 0, 1)
      lastX = p.x
      drag.push({ frac, f })
    }

    /* Up and to the left of the click, and never off the top of the screen. */
    menuAt = { x: at.x - menuW, y: Math.max(PAD, at.y - menuH) }
    const goPt: Pt = { x: menuAt.x + menuW * 0.42, y: menuAt.y + goY }
    path = [
      [200, park],
      [1250, pinch],
      [5900, pinch],
      ...seekKeys,
      [6500 + D, at],
      [6950 + D, at],
      [7550 + D, goPt],
      [8050 + D, goPt],
      [8950 + D, fastPt],
      [9600 + D, fastPt],
      [10350 + D, closePt],
      [10750 + D, closePt],
      [12300 + D, park],
    ]
  }

  let lastStep = -1
  /* The close-up's scale as last written. */
  let zoomed = ''
  let fastOn = false, scaleOn = false, shown = '', tipShown = ''
  let clock = 0

  const frame = (t: number) => {
    /* ── the pointer, one path ── */
    const pp = along(path, t)
    ptr.style.opacity = String(pulse(t, 0, 350, 11900 + D, 12300 + D))
    ptr.style.transform = `translate(${pp.x * u}px, ${pp.y * u}px)`
    ptr.classList.toggle('down', (t > HOLD[0] && t < HOLD[1]) || (t > 6980 + D && t < 7110 + D) || (t > 8150 + D && t < 8280 + D) || (t > 9700 + D && t < 9830 + D) || (t > 10850 + D && t < 10980 + D))

    /* ── 1. the pinch ── */
    const grow = win(t, 1650, 3400) * (1 - win(t, 3950, 5500))
    const s = 1 + (sMax - 1) * grow
    const w = S.w0 * s, h = S.h0 * s
    /* About its center, then kept inside: the corner it touches stays. */
    const x = clamp(rest.x + S.w0 / 2 - w / 2, 0, S.sw - PAD - w)
    const y = clamp(rest.y + S.h0 / 2 - h / 2, MENU, workB - PAD - h)
    mini.style.transform = `translate3d(${x * u}px, ${y * u}px, 0)`
    mini.style.width = `${w * u}px`
    mini.style.height = `${h * u}px`

    /* Two fingers on the trackpad, drawn around the pointer, opening as the
       window grows. */
    const fo = pulse(t, 1250, 1550, 5450, 5800)
    const d = (34 + (w - S.w0) * 0.28) * S.k
    const a = -0.62
    fingers.forEach((f, i) => {
      const sg = i ? 1 : -1
      f.style.opacity = String(fo)
      f.style.transform = `translate(${(pp.x + 6 + sg * Math.cos(a) * d) * u}px, ${(pp.y + 10 + sg * Math.sin(a) * d) * u}px) scale(${0.85 + 0.15 * easeOut((t - 1250) / 500)})`
    })
    limit.style.opacity = String(pulse(t, 1900, 2400, 4800, 5300))

    /* The controls come when the pointer moves over the mini player and go
       when it rests, or leaves for the settings. */
    ui.style.opacity = String(Math.max(pulse(t, 900, 1150, 2400, 2700), pulse(t, 5950, 6200, 8300 + D, 8550 + D)))

    /* ── 2. the precise drag ── */
    /* On a phone, closer in from the moment the pinch has let go until the
       drag is over (CLOSE_UP); back out before the right-click. */
    const zoom = PHONE.matches ? (1 + (CLOSE_UP - 1) * pulse(t, 5500, 6250, 12150, 12650)).toFixed(3) : '1'
    if (zoom !== zoomed) { zoomed = zoom; screen.style.transform = zoom === '1' ? '' : `scale(${zoom})` }
    const held = t >= HOLD[0] && t <= HOLD[1]
    const at = t < HOLD[0] ? null : drag[Math.min(drag.length - 1, Math.floor((t - HOLD[0]) / DT))]
    const frac = at ? at.frac : PLAYED
    for (const p of pieces) {
      const share = clamp((frac - p.a) / (p.b - p.a), 0, 1)
      p.el.style.width = `${share * 100}%`
      p.el.classList.toggle('head', share > 0 && share < 1)
    }
    /* The track is the taller one from the pointer coming onto it until it
       lets go: held, it stays so wherever the pointer is. */
    track.style.setProperty('--grow', pulse(t, HOVER - 120, HOVER + 30, HOLD[1] + 60, HOLD[1] + 210).toFixed(3))

    /* The hover preview: at the pointer while it rests on the bar, at the
       playhead while the bar is held; held, the frame is away and the line
       with the time and the chapter stays. */
    /* From the press on it stays with the playhead, also after the release,
       when it is gone at once: the pointer is off the bar by then. */
    const where = t >= HOLD[0] ? frac : barAt(pp)
    const away = win(t, HOLD[0], HOLD[0] + 160)
    /* Its middle is kept inside the bar by half of what it shows. */
    const half = (frameW * (1 - away) + 96 * away) / 2
    tip.style.opacity = String(t > HOLD[1] ? 0 : win(t, PREVIEW, PREVIEW + 140))
    tip.style.setProperty('--x', (clamp(where * barPx, half, barPx - half)).toFixed(2))
    tip.style.setProperty('--away', away.toFixed(3))
    tip.style.setProperty('--pan', `${(where * 100).toFixed(1)}%`)
    const tipClock = clockOf(where * LENGTH)
    if (tipClock !== tipShown) {
      tipShown = tipClock
      tipTime.textContent = tipClock
      let n = 0
      while (n + 1 < CHAPTERS.length && where >= CHAPTERS[n + 1]) n++
      const name = chapterWords.replace('{n}', String(n + 1))
      if (tipChapter.textContent !== name) tipChapter.textContent = name
    }
    const time = clockOf(frac * LENGTH)
    if (time !== shown) { shown = time; now.textContent = time }
    hint.style.opacity = String(pulse(t, HOLD[0] + 40, HOLD[0] + 200, HOLD[1], HOLD[1] + 180))
    /* The sentence stays until the scale reads below ×1.0, as in the app. */
    const fine = held && !!at && at.f < 0.95
    if (fine) scale.textContent = `×${fmt.format(at.f)}`
    if (fine !== scaleOn) { scaleOn = fine; hint.classList.toggle('on', fine) }

    /* ── 3. the settings ── */
    const mo = pulse(t - D, 7020, 7160, 8180, 8320)
    menu.style.opacity = String(mo)
    menu.style.transform = `translate(${menuAt.x * u}px, ${menuAt.y * u}px) scale(${0.96 + 0.04 * easeOut((t - D - 7020) / 200)})`
    go.classList.toggle('on', t > 7450 + D && t < 8300 + D)

    /* Grows out of the corner by the mini player, shrinks back into it. */
    const opening = easeOut((t - D - 8250) / 320)
    const closing = ease((t - D - 10900) / 260)
    set.style.opacity = String(Math.min(win(t - D, 8250, 8450), 1 - win(t - D, 10900, 11140)))
    set.style.transform = `scale(${(0.9 + 0.1 * opening) - 0.06 * closing})`
    const fOn = t > 9760 + D && t < 11400 + D
    if (fOn !== fastOn) {
      fastOn = fOn
      pick.classList.toggle('on', fOn)
    }

    const si = t < STEPS[1] ? 0 : t < STEPS[2] ? 1 : 2
    if (si !== lastStep) {
      lastStep = si
      steps.forEach((li, i) => li.classList.toggle('on', i === si))
    }
    steps[si]?.style.setProperty('--fill', ((t - STEPS[si]) / (STEPS[si + 1] - STEPS[si])).toFixed(3))
  }

  const remeasure = () => { measure(); lastStep = -1; frame(clock) }
  measure()
  void document.fonts?.ready.then(remeasure)
  addEventListener('load', remeasure, { once: true })
  new ResizeObserver(remeasure).observe(stage)

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    /* One still, the settings open by the mini player and a switch turned in
       them; a card shows its own scene's still: the pinch at its largest,
       the drag at its finest. */
    const STILLS = [3650, HOLD[0] + 2500, 9900 + D]
    const still = (i: number) => {
      clock = STILLS[i]
      lastStep = -1
      frame(clock)
      ptr.style.opacity = '0'
    }
    still(2)
    steps.forEach((li, i) => {
      li.classList.remove('on')
      li.querySelector('button')?.addEventListener('click', () => { still(i); stage.scrollIntoView({ block: 'nearest' }) })
    })
    return
  }

  let raf = 0, prev = 0, lastDraw = 0, inView = false
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick)
    if (now - lastDraw < 1000 / 61) return
    const dt = prev ? Math.min(100, now - prev) : 0
    prev = now
    lastDraw = now
    clock += dt
    /* Once a loop, the sizes again — while the pointer is out of sight: a
       font or a stylesheet that came late moves the rows without resizing
       the stage. */
    if (clock >= P) { clock %= P; measure() }
    frame(clock)
  }
  const run = (on: boolean) => {
    if (on && !raf) { prev = 0; raf = requestAnimationFrame(tick) }
    if (!on && raf) { cancelAnimationFrame(raf); raf = 0 }
  }
  frame(0)
  /* A card takes the loop to the start of its scene, and the desktop into view. */
  steps.forEach((li, i) => li.querySelector('button')?.addEventListener('click', () => {
    clock = STEPS[i]
    measure()
    lastStep = -1
    frame(clock)
    stage.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }))
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; run(inView && !document.hidden) }, { rootMargin: '80px 0px' }).observe(stage)
  document.addEventListener('visibilitychange', () => run(inView && !document.hidden))
}
