/*
  The version 2 page's moving parts: the hero's sun lighting the room, the
  footer's sunrise, the setup panel of the player demo and its sun.
*/
import { barMotion } from './bar-motion.ts'
import { isModest, mountSun, type LiveOptions, type Sun } from './star-mount.ts'
import { mountPicture, PHONE_FILM, SETUP_FILM, SETUP_WIDE_FILM, WIDE_FILM, type Film } from './film.ts'
import { hasGPU } from './software.ts'
import { PHONE } from '../../phone.ts'
import footerSun from '../../assets/sun/footer.avif?url'
import footerWide from '../../assets/sun/footer-wide.avif?url'
import setupSun from '../../assets/sun/setup.avif?url'
import setupWide from '../../assets/sun/setup-wide.avif?url'
import { mountLens, mountLiveLens } from './lens.ts'

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches

/* The sun of a place is one of three things:

   - the live star, where there is WebGPU on a real GPU;
   - a film of it in the hero and the set-up demo, and a picture in the footer,
     where there is not, or where the star draws but too slowly. A phone and a tablet get them at once:
     building the star's shaders holds their browsers for seconds;
   - a picture only, where the processor draws the page.

   How fast a GPU is cannot be asked, only measured, and the hero's star is
   measured anyway: once it has had to leave full resolution, the bigger suns
   below are not live from the start (`isModest`).

   `?sun=film` shows the page as a browser without WebGPU gets it. */
const onPhone = matchMedia(PHONE).matches
const noStar = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).get('sun') === 'film'
/** `picture` is its address, or the hero's own still; the film, if any, follows it. */
function sunIn(canvas: HTMLCanvasElement, picture: string | HTMLImageElement, film: Film | undefined, opts: LiveOptions): Sun {
  const still = typeof picture === 'string'
  let image: HTMLImageElement | undefined
  const load = () => {
    if (!still) return picture
    if (!image) { image = new Image(); image.src = picture }
    return image
  }
  const show = (canvas: HTMLCanvasElement, film?: Film) => {
    /* The hero's comes in by the opening; the others from their backgrounds. */
    const onReady = () => { if (still && !reduce) canvas.animate([{ opacity: 0 }, { opacity: 1 }], 600); opts.onReady?.() }
    return mountPicture(canvas, {
      ...opts, onReady, image: load(), film,
      /* A picture costs its size once, so it gets every pixel of the screen; the
         live star's own limit is two to a point (sun-loop.ts). */
      scale: Math.max(1, devicePixelRatio / 2), maxPixels: 3_600_000,
    })
  }
  let sun: Sun | null
  if (noStar || (still && isModest())) sun = show(canvas, film)
  else {
    sun = mountSun(canvas, {
      ...opts,
      standIn: () => load().decode(),
      onUnavailable(canvas) {
        if (!still) opts.onUnavailable(canvas)
        if (hasGPU()) sun = show(canvas, film)
        else sun = still ? show(canvas) : null
      },
    })
  }
  return { draw: () => sun?.draw(), destroy: () => sun?.destroy() }
}

/* ── the hero: dark until the sun on the screen catches ─────────────────── */

function initHero() {
  const hero = document.querySelector<HTMLElement>('.v2-hero')
  const canvas = hero?.querySelector<HTMLCanvasElement>('canvas[data-sun="screen"]')
  const poster = hero?.querySelector<HTMLImageElement>('.v2-poster img')
  if (!hero || !canvas || !poster) return

  /* The timeline of the opening, from this script's start (see v2.css): over
     in two seconds, before a reader has scrolled past it. */
  const WAKE = 200
  const KINDLE = 450
  const RAMP = 1500
  let born = 0

  /* x: 0 → 1 across the ramp. The sun's brightness is a smooth rise with a
     flare on top that peaks a little past the middle and dies away. */
  const phase = () => (born ? Math.min(1, Math.max(0, (performance.now() - born - KINDLE) / RAMP)) : 0)
  const burstAt = (x: number) => 0.42 * Math.exp(-(((x - 0.6) / 0.14) ** 2))
  const ignite = () => {
    if (reduce) return 1
    const x = phase()
    return x * x * (3 - 2 * x) + burstAt(x)
  }

  /* The glass bar refracts the sun (lens.ts), coming in with the bar itself:
     the same progress as its CSS in v2.css, `(rise - 0.5) / 0.28`. */
  const gp = canvas.closest<HTMLElement>('.gp')
  let rise = 0
  let lens: ReturnType<typeof mountLiveLens> = null
  /* After the first paint: its WebGL context is the page's first, and the
     browser answers for it on the spot. The bar is not in view yet. */
  if (gp) requestAnimationFrame(() => setTimeout(() => { lens = mountLiveLens(gp, () => { if (reduce) sun?.draw() }, () => (rise - 0.5) / 0.28) }))

  /* Each write restyles everything in the hero that reads the property, so a
     value is written only when its text changes: `--lit` to two places (the
     flicker survives, a third place no eye sees), and `--burst` and `--rise`
     not at all once the opening is over and they are 0 and 1 for good. */
  const written: Record<string, string> = {}
  const put = (name: string, value: string) => {
    if (written[name] === value) return
    written[name] = value
    hero.style.setProperty(name, value)
  }
  let lit = false
  let opened = false
  /* One step of the opening at time `t` (seconds): the room's light, the
     flare, the player's panels. The live sun calls it with each frame it
     draws; until it draws, the still of it does (`still` below). */
  const light = (t: number) => {
    const x = reduce ? 1 : phase()
    const base = x * x * (3 - 2 * x)
    const burst = reduce ? 0 : burstAt(x)
    const flicker = 0.93 + 0.05 * Math.sin(t * 0.9) + 0.02 * Math.sin(t * 2.3)
    put('--lit', (base * flicker + burst).toFixed(2))
    if (!opened) {
      put('--burst', burst.toFixed(3))
      put('--rise', base.toFixed(3))
      opened = x >= 1
    }
    rise = base
    if (!lit && x > 0.72) { lit = true; hero.classList.add('is-lit') }
    return x
  }

  /* The kindling does not wait for the star's shaders: they take a browser
     from a few dozen milliseconds to several seconds on a first visit (a
     first visit under Windows), and a dark screen that
     long reads as a broken page. A still of the same sun (`.v2-poster`,
     the hero's own framing, V2.astro) is lit instead, on the same timeline,
     as soon as it has loaded; the live sun fades in over it once it draws
     (`.is-live`, v2.css), at whatever point of the opening that is. */
  const begin = () => { born ||= performance.now() }
  let drawing = false
  const still = () => {
    if (drawing) return
    const x = light(performance.now() / 1000)
    if (x < 1) requestAnimationFrame(still)
  }
  {
    const kindle = () => { if (drawing) return; begin(); requestAnimationFrame(still) }
    /* `decode()` settles once the picture can be painted without a hitch; a
       picture that failed to load leaves the opening to the live sun. */
    const loaded = poster.complete ? Promise.resolve() : new Promise((ok) => poster.addEventListener('load', ok, { once: true }))
    /* A phone on a slow network does not wait for it either: a plain sun of
       gradients is under it (v2.css) and the opening lights that one. */
    const late = onPhone ? new Promise<void>((ok) => setTimeout(ok, 1200)) : new Promise<void>(() => {})
    Promise.race([loaded.then(() => poster.decode()), late]).then(() => setTimeout(kindle, reduce ? 0 : WAKE), () => {})
  }

  const sun = sunIn(canvas, poster, onPhone ? PHONE_FILM : WIDE_FILM, {
    center: [0.5, 0.52],
    radius: 0.37,
    spin: 0.014,
    scale: 0.85,
    maxPixels: 900_000,
    /* The star's own pace reads as hurried on a screen this small; the two
       close-ups below, where the same motion covers more of the picture,
       run at half. */
    pace: 1 / 1.5,
    ignite,
    onReady() { begin(); hero.classList.add('is-live') },
    /* No star, or it gave out after drawing: the still comes back, lit by the
       same opening from wherever it is, and the film follows where there is
       one. */
    onUnavailable() {
      drawing = false
      hero.classList.remove('is-live')
      begin()
      requestAnimationFrame(still)
    },
    onFrame: (t, source, fresh) => {
      drawing = true
      light(t)
      lens?.frame(source, fresh)
    },
  })

  if (reduce) { hero.classList.add('is-wake', 'is-lit'); return }
  /* Not on `load`: that waits for every picture further down the page. */
  setTimeout(() => hero.classList.add('is-wake'), WAKE)
}

/* ── the footer's sun ───────────────────────────────────────────────────── */

function initFooter() {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-sun="footer"]')
  if (!canvas) return
  /* The disc's centre sits below the footer: only its upper limb rises into
     view, about a third of the footer tall on a wide screen. Below 900 px
     the links stack under the description and run most of the footer's
     height, so the arc stays low, in the room v2.css leaves under the last
     line at the same width, and no link is read over the disc. The pictures,
     footer.avif below 900 px and footer-wide.avif, are rendered with these
     numbers (a phone's disc is a little higher than the star's). */
  const narrow = () => matchMedia('(max-width: 900px)').matches
  /* The canvas is taller than the footer by this share of it (`--rise`,
     v2.css), upwards; the disc is placed in footer heights, so both numbers
     are brought to the canvas's. */
  const tall = 1 + 0.32
  whenNear(canvas, () => {
    const low = narrow(), picture = noStar && low
    sunIn(canvas, low ? footerSun : footerWide, undefined, {
      onUnavailable: source => source.closest('.v2-foot')?.classList.add('no-gl'),
      center: [0.5, (picture ? -0.7 : low ? -0.8 : -0.78) / tall],
      radius: (low ? 0.9 : 1.2) / tall,
      spin: 0.008,
      halo: 0.42,
      pace: 0.5,
      // Only the faint upper sky is in view as the footer scrolls in.
      startLight: !reduce,
      scale: 1,
      maxPixels: 3_000_000,
    })
  })
}

/* Runs `fn` once, when `el` first comes within a screen of the viewport: a
   browser allows a page only so many WebGL contexts, and a section thousands
   of pixels down need not hold one before anybody scrolls towards it. */
function whenNear(el: Element, fn: () => void) {
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    io.disconnect()
    fn()
  }, { rootMargin: '100% 0px' })
  io.observe(el)
}

/* ── the setup panel ────────────────────────────────────────────────────── */

/*
  The panel's cards set the player's data attributes for real, linked the
  way the app links them (appearance.ts on the v2 branch): a choice nobody
  picked follows the ones above it and says "auto" — the bar follows the
  theme, the preview follows the bar — and a picked one stays through later
  changes until it is sent back. The minimal bar has no plate for a preview
  to sit on, so there it is always above, and the other card is disabled; nor
  can it float, so a floating size is kept and not applied until the bar can.
  The sizes are the app's width and density in one: a floating bar is compact.

  Style changes run on CSS transitions (v2.css explains the directions); a
  change of layout, which CSS cannot animate, is moved by bar-motion.ts.
*/
type Key = 'theme' | 'mode' | 'preview' | 'layout' | 'size'

function initSheet() {
  document.querySelectorAll<HTMLElement>('.gp').forEach((gp) => {
    const sheet = gp.querySelector<HTMLElement>('.gp-sheet')
    if (!sheet) return
    const base = { theme: gp.dataset.theme ?? 'glass', layout: gp.dataset.layout ?? 'center', size: gp.hasAttribute('data-compact') ? 'compact' : 'regular' }
    const picks: Partial<Record<Key, string>> = {}
    const osc = gp.querySelector<HTMLElement>('.gp-osc'), plate = osc?.querySelector<HTMLElement>('.gp-plate')
    const move = osc && plate && !reduce ? barMotion(osc, plate) : (fn: () => void) => fn()

    const look = () => {
      const theme = picks.theme ?? base.theme
      const mode = picks.mode ?? theme
      const size = picks.size ?? base.size
      return {
        theme, mode,
        preview: mode === 'minimal' ? 'above' : picks.preview ?? 'above',
        layout: picks.layout ?? base.layout,
        size: mode === 'minimal' && size === 'floating' ? 'regular' : size,
      }
    }

    const apply = () => {
      const l = look()
      gp.dataset.theme = l.theme
      gp.dataset.mode = l.mode
      gp.dataset.preview = l.preview
      gp.dataset.layout = l.layout
      gp.toggleAttribute('data-compact', l.size !== 'regular')
      if (l.size === 'floating') gp.dataset.width = 'floating'
      else delete gp.dataset.width
      sheet.querySelectorAll<HTMLButtonElement>('button[data-set]').forEach((x) => {
        const k = x.dataset.set as Key
        x.setAttribute('aria-pressed', String(l[k] === x.dataset.value))
        x.disabled = l.mode === 'minimal' && ((k === 'preview' && x.dataset.value !== 'above') || (k === 'size' && x.dataset.value === 'floating'))
      })
      /* "auto" is a state, not a control, until something is picked: disabled
         then, so the keyboard and a screen reader skip a button that would do
         nothing. */
      sheet.querySelectorAll<HTMLButtonElement>('.look-auto').forEach((x) => {
        const picked = x.dataset.auto! in picks
        x.toggleAttribute('data-picked', picked)
        x.disabled = !picked
      })
    }

    /* A theme or a bar style alone is CSS's, the bar's way out to the edges
       included; one that takes a floating bar with it is a change of layout. */
    const change = (key: Key, fn: () => void) => {
      const wide = look().size !== 'floating'
      fn()
      if ((key === 'theme' || key === 'mode') && wide === (look().size !== 'floating')) apply()
      else move(apply)
    }

    sheet.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>('button')
      if (!b || b.disabled) return
      /* An accent repaints the panel only: its five values ride on the swatch. */
      if (b.dataset.accent) {
        sheet.setAttribute('style', b.dataset.vars ?? '')
        /* The bar's repeat button is on, in the accent; a white one is told by a ground. */
        osc?.style.setProperty('--acc-bar', sheet.style.getPropertyValue('--acc-bar'))
        osc?.style.setProperty('--acc-ground', b.dataset.accent === 'white' ? 'rgba(255, 255, 255, 0.2)' : 'transparent')
        sheet.querySelectorAll('[data-accent]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
        const named = sheet.querySelector('.look-named')
        if (named) named.textContent = b.dataset.name ?? ''
        return
      }
      const auto = b.dataset.auto as Key | undefined
      if (auto) {
        if (!(auto in picks)) return
        change(auto, () => { delete picks[auto] })
        /* The button just disabled itself; the focus goes to the row's choice
           rather than falling back to the top of the page. */
        b.closest('.look-row')?.querySelector<HTMLElement>('[aria-pressed="true"]:not(:disabled)')?.focus()
        return
      }
      const key = b.dataset.set as Key | undefined, value = b.dataset.value
      if (key && value) change(key, () => { picks[key] = value })
    })
    apply()
  })
}

/* ── the setup's backdrop: the same sun, closer ─────────────────────────── */

/* The hero shows the whole disc and the footer its rising arc; behind the
   setup the camera is in close — the limb across the frame, prominences off
   its edge — so the third sun reads as another shot, not the same one. */

function initSetupSun() {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-sun="setup"]')
  const gp = canvas?.closest<HTMLElement>('.gp')
  if (!canvas || !gp) return
  /* The seek preview shows the same film: the frame behind it, small. It is
     copied in the sun's own frame callback, while the canvas still holds
     the frame, and only a few times a second — a thumbnail need not be live. */
  const thumb = gp.querySelector<HTMLElement>('.pv-img')
  let pv: CanvasRenderingContext2D | null = null
  let copied = -1
  if (thumb) {
    const c = document.createElement('canvas')
    c.className = 'pv-live'
    thumb.append(c)
    pv = c.getContext('2d')
  }
  const copy = (t: number, source: HTMLCanvasElement, fresh = true) => {
    /* Either way round: the earlier sun, when it takes over, starts its clock again. */
    if (!pv || !thumb || Math.abs(t - copied) < 0.12) return
    const w = Math.round(thumb.clientWidth * devicePixelRatio), h = Math.round(thumb.clientHeight * devicePixelRatio)
    if (!w || !h || (!fresh && copied >= 0 && pv.canvas.width === w && pv.canvas.height === h)) return
    if (pv.canvas.width !== w || pv.canvas.height !== h) { pv.canvas.width = w; pv.canvas.height = h }
    /* The film's frame, not the window: the canvas is 16:10, the thumbnail
       16:9, so a sliver goes off the top and bottom. */
    const sh = source.width * (h / w)
    pv.drawImage(source, 0, (source.height - sh) / 2, source.width, sh, 0, 0, w, h)
    copied = t
    thumb.classList.add('is-live')
  }
  whenNear(gp, () => {
    const lens = mountLiveLens(gp, () => { if (reduce) sun?.draw() })
    const upright = gp.clientHeight > gp.clientWidth
    const sun = sunIn(canvas, upright ? setupSun : setupWide, upright ? SETUP_FILM : SETUP_WIDE_FILM, {
      center: [0.05, -0.58], radius: 1.2, spin: 0.004, scale: 0.8, maxPixels: 800_000,
      /* Half a turn round: as the star starts, a white-hot active region lies
         right under the left of the glass bar, and the time and the volume
         cannot be read over it. Measured over the first three minutes, the
         bar's left third peaks at 0.66 of white from a start of 0 and at 0.44
         from here, in the middle of a calm stretch 180° wide — at this spin,
         some six minutes before a region comes round (twelve at
         half pace). */
      turn: Math.PI,
      pace: 0.5,
      onUnavailable: () => gp.classList.add('no-gl'),
      onFrame: (t, source, fresh) => { lens?.frame(source, fresh); copy(t, source, fresh) },
    })
  })
}

/* ── "Lighter": the meters fill in view; the system switch ─────────────── */

/* Which system shows is CSS's (v2.css, `.v2-sys`), from the visitor's
   `data-os` until the switch is used; a press only writes `data-pick` and
   keeps the buttons' pressed state true to what is on screen. */
function initBench() {
  const el = document.querySelector<HTMLElement>('.v2-bench')
  if (!el) return
  const buttons = [...el.querySelectorAll<HTMLButtonElement>('[data-pick]')]
  const sync = () => {
    const shown = el.dataset.pick ?? (document.documentElement.dataset.os === 'macos' ? 'macos' : 'windows')
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.pick === shown))
  }
  for (const b of buttons) b.addEventListener('click', () => { el.dataset.pick = b.dataset.pick; sync() })
  sync()
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) { el.classList.add('is-in'); io.disconnect() }
  }, { threshold: 0.25 })
  io.observe(el)
}

/* ── menus out of the window: the membrane ─────────────────────────────── */

/*
  Right-click, and the menu opens inside a small window, slides right and
  presses against its edge; the edge gives like a membrane (the window's clip
  path and the menu's clip follow one curve), then the menu breaks through,
  the edge springs back, and the submenu shoots out after it. Loops with a
  pause while the stage is in view; with reduced motion, the end state.
*/
function initEscape() {
  const stage = document.querySelector<HTMLElement>('.v2-escape-stage')
  const mini = stage?.querySelector<HTMLElement>('.v2-mini')
  const menu = stage?.querySelector<HTMLElement>('.v2-menu:not(.v2-submenu)')
  const sub = stage?.querySelector<HTMLElement>('.v2-submenu')
  const head = menu?.querySelector<HTMLElement>('.m-i.on')
  const edgeP = stage?.querySelector<SVGPathElement>('.v2-rim .edge')
  const bulgeP = stage?.querySelector<SVGPathElement>('.v2-rim .bulge')
  if (!stage || !mini || !menu || !sub || !head || !edgeP || !bulgeP) return

  /* The phone's layout (v2.css): a smaller stage under the window. */
  const narrowQ = matchMedia('(max-width: 520px)')
  const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
  const ease = (u: number) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u) }
  /* 0 → 1 with an overshoot that rings out. */
  const spring = (u: number, k: number, w: number) => 1 - Math.exp(-k * u) * Math.cos(w * u)
  const P = 7000, R = 12

  /* Every size the frame needs, read here — at the start and whenever a box
     changes size — and never in the frame itself, where a read right after
     the previous frame's writes would force a layout sixty times a second.
     TOP is where the window's own box starts below the stage's (v2.css). */
  let TOP = 40, ext = 90, ww = 0, wh = 0, mw = 0, mh = 0, stageW = 0, subW = 0, headTop = 0
  const measure = () => {
    TOP = mini.parentElement?.offsetTop ?? 40
    ext = parseFloat(getComputedStyle(mini).getPropertyValue('--ext')) || 90
    ww = mini.offsetWidth - ext
    wh = Math.round((ww * 10) / 16)
    mw = menu.offsetWidth
    mh = menu.offsetHeight
    /* The menu opens whole inside the window, so that only the edge it
       presses against gives: at 16:10 the window is too low for it at any
       width, so it is drawn as tall as the menu needs, and the stage with it. */
    for (let i = 0; i < 2; i++) wh = Math.max(wh, Math.ceil(Math.min(34, wh * 0.18) + mh + 14))
    stage.style.height = `${Math.max(narrowQ.matches ? 236 : 360, TOP + wh + 24)}px`
    mini.style.setProperty('--win-h', `${wh}px`)
    stageW = stage.clientWidth
    subW = sub.offsetWidth
    headTop = head.offsetTop
  }
  measure()

  const frame = (t: number) => {
    const x1 = ww, y0 = TOP, y1 = TOP + wh
    const my = y0 + Math.min(34, wh * 0.18)
    /* The stretch of edge that gives: a little more than the menu's height. */
    const cyT = Math.max(y0 + R, my - 10), cyB = Math.min(y1 - R, my + mh + 10), cy = (cyT + cyB) / 2, span = cyB - cyT
    const mx0 = x1 - mw - 10, push = Math.min(46, ext * 0.5), mxT = x1 - mw * 0.42
    let mx = mx0, b = 0, op = 0, sc = 0.94, clip = true, sOp = 0, sx = 0

    if (t >= 500) { op = ease((t - 500) / 220); sc = 0.94 + 0.06 * ease((t - 500) / 260) }
    if (t >= 900 && t < 1800) { mx = mx0 + push * ease((t - 900) / 900); b = Math.max(0, mx + mw - x1) * 0.95 }
    if (t >= 1800) {
      const u = (t - 1800) / 1000, from = mx0 + push
      mx = from + (mxT - from) * spring(u, 5.5, 10)
      clip = false
      b = Math.max(0, from + mw - x1) * 0.95 * Math.exp(-4.5 * u) * Math.cos(16 * u)
    }
    if (t >= 2350) { const u = (t - 2350) / 1000; sOp = ease(u * 4); sx = -46 * (1 - spring(u, 6, 12)) }
    if (t > 5600) { const f = 1 - ease((t - 5600) / 600); op *= f; sOp *= f }

    const k = span * 0.22
    /* One outline, drawn at an offset: the window's clip is in its own box,
       which starts TOP below the stage's. */
    const outline = (dy: number) => {
      const Y = (y: number) => (y - dy).toFixed(1)
      const curve = `C${x1} ${Y(cyT + k)} ${x1 + b} ${Y(cy - k)} ${x1 + b} ${Y(cy)} C${x1 + b} ${Y(cy + k)} ${x1} ${Y(cyB - k)} ${x1} ${Y(cyB)}`
      return {
        curve: `M${x1} ${Y(cyT)} ${curve}`,
        shape: `M${R} ${Y(y0)} H${x1 - R} Q${x1} ${Y(y0)} ${x1} ${Y(y0 + R)} V${Y(cyT)} ${curve} V${Y(y1 - R)} Q${x1} ${Y(y1)} ${x1 - R} ${Y(y1)} H${R} Q0 ${Y(y1)} 0 ${Y(y1 - R)} V${Y(y0 + R)} Q0 ${Y(y0)} ${R} ${Y(y0)} Z`,
      }
    }
    const onStage = outline(0)
    mini.style.clipPath = `path('${outline(TOP).shape}')`
    edgeP.setAttribute('d', onStage.shape)
    bulgeP.setAttribute('d', onStage.curve)
    bulgeP.style.opacity = String(clamp(Math.abs(b) / 10, 0, 1))

    menu.style.left = `${mx}px`
    menu.style.top = `${my}px`
    menu.style.opacity = String(op)
    menu.style.transform = `scale(${sc})`
    if (clip) {
      /* The window's edge holds the menu in only as far down as the window
         goes: on a phone the window is low and the menu hangs below it, and
         what hangs there is outside already. */
      const ex = x1 - mx, ty = cyT - my, by = cyB - my, cl = cy - my, wb = Math.min(y1 - my, mh + 60)
      menu.style.clipPath = `path('M -60 -60 H ${ex} V ${ty} C ${ex} ${ty + k} ${ex + b} ${cl - k} ${ex + b} ${cl} C ${ex + b} ${cl + k} ${ex} ${by - k} ${ex} ${by} V ${wb} H ${mw + 60} V ${mh + 60} H -60 Z')`
    } else menu.style.clipPath = 'none'
    sub.style.left = `${Math.min(mxT + mw - 8, stageW - subW)}px`
    /* Level with the row it opens from, its first row against that row. */
    sub.style.top = `${my + headTop - 7}px`
    sub.style.opacity = String(sOp)
    sub.style.transform = `translateX(${sx}px)`
  }

  /* The menus' sizes change with the late web font, without the stage resizing. */
  let onResize = () => {}
  const resized = new ResizeObserver(() => { measure(); onResize() })
  if (reduce) {
    onResize = () => frame(4200)
    frame(4200)
    for (const el of [stage, menu, sub]) resized.observe(el)
    return
  }
  frame(0)
  /* At most 60 frames a second, and none while nothing moves: before the
     menu appears, once the submenu's spring has settled until the fade, and
     after the fade. Each still stretch is drawn once, on entering it (or
     after a resize), then left alone. */
  const still = (t: number) => t < 500 || (t > 3500 && t < 5600) || t > 6250
  let raf = 0, t0 = 0, last = 0, settled = false
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop)
    if (now - last < 1000 / 60 - 2) return
    last = now
    const t = (now - t0) % P
    if (still(t) && settled) return
    settled = still(t)
    frame(t)
  }
  onResize = () => { settled = false }
  for (const el of [stage, menu, sub]) resized.observe(el)
  new IntersectionObserver(([e]) => {
    if (e.isIntersecting && !raf) { t0 = performance.now(); settled = false; raf = requestAnimationFrame(loop) }
    else if (!e.isIntersecting && raf) { cancelAnimationFrame(raf); raf = 0 }
  }, { threshold: 0.3 }).observe(stage)
}

/* ── on a phone: the page's address, sent on ──────────────────────────── */

/* The system's share sheet where there is one (a phone has one: mail, a
   message to oneself, AirDrop); else the address is copied and the button
   says so; else a mail with the address in it. Without the fragment, so the
   computer opens the page at its top. What the button says once the address
   is copied is the page's language's (`data-copied`, V2.astro). */
function initSend() {
  document.querySelectorAll<HTMLButtonElement>('.v2-send').forEach((b) => {
    const label = b.querySelector<HTMLElement>('span')
    const said = label?.textContent ?? ''
    const copied = label?.dataset.copied ?? said
    let back = 0
    b.addEventListener('click', async () => {
      const url = location.href.split('#')[0]
      if (navigator.share) {
        try { await navigator.share({ title: document.title, url }); return }
        catch (e) { if ((e as DOMException).name === 'AbortError') return }
      }
      try {
        await navigator.clipboard.writeText(url)
        if (label) {
          label.textContent = copied
          clearTimeout(back)
          back = window.setTimeout(() => { label.textContent = said }, 4000)
        }
      } catch {
        location.href = `mailto:?subject=${encodeURIComponent(document.title)}&body=${encodeURIComponent(url)}`
      }
    })
  })
}

export function initV2() {
  initSend()
  initHero()
  initFooter()
  initSheet()
  initSetupSun()
  document.querySelectorAll<HTMLElement>('[data-lens]').forEach((gp) => whenNear(gp, () => mountLens(gp)))
  initBench()
  initEscape()
}
