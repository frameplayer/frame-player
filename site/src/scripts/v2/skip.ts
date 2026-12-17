/*
  "Skip the intro" (components/v2/SkipSection.astro): the player window in an
  episode's credits, "Next episode" counting down five seconds, a cut to the
  next episode — and that episode runs past in two seconds, playhead and clock
  together, to its own credits, where the next round starts. So the loop only
  ever goes forward: nothing jumps back.

  The countdown's wash is one CSS transition and the rest is a handful of
  timeouts per round; frames are asked for only while an episode runs past. It
  runs only while the section is on screen, and starts from the credits of the
  episode it was on each time it comes back. Under reduced motion the window
  holds one frame mid-countdown.
*/

/* The episodes' lengths, in turn, and how long their credits are. */
const TOTALS = [43 * 60 + 30, 44 * 60 + 5, 42 * 60 + 48, 45 * 60 + 12]
const CREDITS = 97
/* The episode the section opens on, and how many a season has. */
const FIRST = 4
const SEASON = 10
/* How long an episode takes to run past, ms. */
const RUN = 2000
/* How far the picture flies in meanwhile, and the copies its streaks are made of. */
const ZOOM = 0.55
const COPIES = 7

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const two = (n: number) => String(n).padStart(2, '0')

export function initSkip() {
  const sec = document.getElementById('skip')
  const shot = sec?.querySelector<HTMLElement>('.sk-shot')
  const gp = shot?.querySelector<HTMLElement>('.gp')
  const osc = gp?.querySelector<HTMLElement>('.gp-osc')
  const count = shot?.querySelector<HTMLElement>('.sk-label b')
  const title = gp?.querySelector<HTMLElement>('.gp-title')
  const t0 = gp?.querySelector<HTMLElement>('.gp-t0')
  const t1 = gp?.querySelector<HTMLElement>('.gp-total')
  if (!sec || !shot || !gp || !osc || !count || !title || !t0 || !t1) return
  const card = shot.querySelector<HTMLElement>('.sk-card b')
  const openings = [...shot.querySelectorAll<HTMLElement>('.sk-open')]
  if (!card || !openings.length) return
  const name = shot.dataset.title ?? ''
  const episode = shot.dataset.episode ?? ''

  /* The skip row stands 10px (in app terms) over the bar's top edge: where
     that is depends on the window's size, so it is measured on resize only. */
  new ResizeObserver(() => {
    const h = gp.clientHeight
    if (h) shot.style.setProperty('--sk-reach', `${h - osc.offsetTop}px`)
  }).observe(gp)

  /* Episodes since the section was opened: 0 is the one it starts on. */
  let ep = 0
  const total = () => TOTALS[ep % TOTALS.length]
  const credits = () => total() - CREDITS
  const show = (at: number) => {
    t0.textContent = clock(at)
    gp.style.setProperty('--pos', `${((at / total()) * 100).toFixed(2)}%`)
  }
  const open = () => {
    const n = FIRST - 1 + ep
    const number = (n % SEASON) + 1
    title.textContent = name.replace(/S\d+E\d+/, `S${two(Math.floor(n / SEASON) + 1)}E${two(number)}`)
    card.textContent = episode.replace('{n}', String(number))
    t1.textContent = clock(total())
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced) {
    sec.classList.add('is-lit')
    shot.classList.add('has-skip')
    count.textContent = '3'
    shot.querySelector<HTMLElement>('.sk-btn')!.style.backgroundSize = '40% calc(100% + 2px)'
    show(credits() + 2)
    return
  }

  for (const o of openings) {
    const img = o.querySelector('img')
    for (let i = 1; img && i <= COPIES; i++) {
      const copy = img.cloneNode() as HTMLImageElement
      copy.style.setProperty('--i', String(i))
      img.parentElement!.append(copy)
    }
  }
  const fly = (o: HTMLElement, z: number, v: number) => {
    o.style.setProperty('--z', z.toFixed(4))
    o.style.setProperty('--v', v.toFixed(4))
  }

  let timers: number[] = []
  let frame = 0
  const at = (ms: number, fn: () => void) => { timers.push(window.setTimeout(fn, ms)) }
  const stop = () => { timers.forEach(clearTimeout); timers = []; cancelAnimationFrame(frame) }
  const reset = () => {
    shot.classList.remove('has-skip', 'is-counting', 'is-taken', 'is-titled')
    openings.forEach((o) => { o.classList.remove('is-now', 'is-run'); fly(o, 1, 0) })
    count.textContent = '5'
    show(credits())
  }

  /* The episode runs past: the playhead eases from where it is to the credits,
     the clock with it, and the picture flies in at the playhead's own speed and
     dissolves into them on the way. */
  const run = (from: number) => {
    const to = credits()
    const start = performance.now()
    const pic = openings[(ep - 1) % openings.length]
    pic.classList.add('is-run')
    const step = (now: number) => {
      const x = Math.min(1, Math.max(0, (now - start) / RUN))
      const p = x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2
      show(from + (to - from) * p)
      fly(pic, 1 + ZOOM * p, 4 * Math.min(x, 1 - x) ** 2)
      if (x < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    at(RUN * 0.6, () => pic.classList.remove('is-now'))
    at(RUN + 300, () => { pic.classList.remove('is-run'); fly(pic, 1, 0); round() })
  }

  const round = () => {
    timers = []
    const a = credits()
    shot.classList.add('is-on')
    at(700, () => { shot.classList.add('has-skip', 'is-counting') })
    for (let s = 1; s <= 5; s++) {
      at(700 + s * 1000, () => {
        show(a + s)
        if (s < 5) count.textContent = String(5 - s)
      })
    }
    /* Taken: the button lights as if pressed, and the window cuts. */
    at(5700, () => { shot.classList.add('is-taken') })
    at(5950, () => {
      openings[ep % openings.length].classList.add('is-now')
      ep++
      shot.classList.remove('has-skip')
      shot.classList.add('is-titled')
      open()
      show(0)
    })
    at(6300, () => { shot.classList.remove('is-counting', 'is-taken'); count.textContent = '5' })
    for (let s = 1; s <= 3; s++) at(5950 + s * 1000, () => show(s))
    at(8800, () => { shot.classList.remove('is-titled') })
    at(9300, () => run(3))
  }

  new IntersectionObserver(([e]) => {
    if (e.isIntersecting) {
      sec.classList.add('is-lit')
      if (!timers.length) { reset(); round() }
    } else if (timers.length) {
      stop()
      reset()
      shot.classList.remove('is-on')
    }
  }, { threshold: 0.3 }).observe(shot)
}
