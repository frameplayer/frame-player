/*
  The upscaling section (components/v2/UpscaleSection.astro): the first time
  the window comes into view, the Picture menu's "Upscaling" block opens, the
  pointer rests on RTX, RTX is chosen, the menu closes, and the corner plate
  plays from "RTX OFF" to "RTX ON" over a picture that turns sharp. The sharp
  picture holds for a while, then the window goes back to plain and soft and
  the whole thing plays again, like the page's other mocks, while it is in
  view. Without motion the end state is shown straight away.

  Everything moving is CSS (attributes on `.up-win`); this only sequences it
  with a handful of timeouts and keeps `--k`, the mock's scale, in step with
  the window's width.
*/

/** The width of a player window the app's own pixels are drawn for. */
const APP_WIDTH = 1180

/** When each step happens, from the moment the window is in view (ms). */
const MENU_AT = 400
const HOVER_AT = 950
const CHOOSE_AT = 1250
const CLOSE_AT = 1900
const PLATE_AT = 2100
/** The plate's green field has covered "OFF" (50 % of its 2 s). */
const SHARP_AT = PLATE_AT + 1000
const PLATE_END = PLATE_AT + 2000
/** One round: the sharp picture holds about six seconds before the next. */
const LOOP = 11000

export function initUpscale() {
  const win = document.querySelector<HTMLElement>('#upscale .up-win')
  if (!win) return
  const still = window.matchMedia('(prefers-reduced-motion: reduce)')
  let timers: number[] = []
  let round = 0

  const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms))
  const set = (name: string, value: string | null) => {
    if (value === null) win.removeAttribute(name)
    else win.setAttribute(name, value)
  }

  const clear = () => {
    timers.forEach((t) => clearTimeout(t))
    timers = []
    clearTimeout(round)
    round = 0
  }

  /** RTX ON, sharp, the menu closed. */
  const finish = () => {
    clear()
    set('data-menu', null)
    set('data-hover', null)
    set('data-mode', 'rtx')
    set('data-sharp', '')
    set('data-plate', 'still')
  }

  /** Back to the start: plain scaling, soft, no plate. */
  const rewind = () => {
    set('data-menu', null)
    set('data-hover', null)
    set('data-mode', 'off')
    set('data-sharp', null)
    set('data-plate', null)
  }

  const play = () => {
    if (still.matches) return finish()
    clear()
    rewind()
    at(MENU_AT, () => set('data-menu', ''))
    at(HOVER_AT, () => set('data-hover', ''))
    at(CHOOSE_AT, () => set('data-mode', 'rtx'))
    at(CLOSE_AT, () => set('data-menu', null))
    at(PLATE_AT, () => set('data-plate', 'play'))
    at(SHARP_AT, () => set('data-sharp', ''))
    at(PLATE_END, () => set('data-plate', 'still'))
    round = window.setTimeout(play, LOOP)
  }

  // Reduced motion shows the end state even before the section is reached.
  if (still.matches) finish()
  still.addEventListener('change', () => {
    if (still.matches) finish()
  })

  new ResizeObserver(([e]) => {
    const w = e.contentRect.width
    win.style.setProperty('--k', String(Math.min(1, w / APP_WIDTH).toFixed(4)))
  }).observe(win)

  /* Out of view the round stops where it is and starts over on the way back in. */
  const io = new IntersectionObserver(
    ([e]) => {
      if (still.matches) return
      if (e.isIntersecting) { if (!round) play() }
      else clear()
    },
    { threshold: 0.5 },
  )
  io.observe(win)
}
