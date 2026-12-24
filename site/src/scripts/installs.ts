/**
 * The installation count in the hero, live while somebody is looking at it.
 *
 * The page is a file and carries the count it was built with, under a
 * placeholder (`.installs`, base.css) until the current one arrives. From then
 * on the counter is asked again every {@link POLL_MS}, only while the line is
 * on the screen and the tab is in front; a tab left open costs nothing.
 *
 * When it cannot be reached, the number of the build is shown: a little old,
 * and still true.
 */
import { INSTALLS_PATH, installsCount, readInstalls } from '../installs.ts'
import { localeOf } from '../i18n/locales.ts'

const POLL_MS = 20_000
/** Longer than this behind the placeholder is worse than a number of yesterday. */
const PATIENCE_MS = 2500
const COUNT_UP_MS = 1400
const ROLL_MS = 450

export function initInstalls(): void {
  const el = document.querySelector<HTMLElement>('[data-installs]')
  if (!el) return
  const lang = localeOf(location.pathname)
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const built = Number(el.dataset.installs)
  /** What is on the screen; null while that is the placeholder. */
  let shown: number | null = null
  let askedAt = -Infinity
  let timer = 0
  let visible = false

  const show = (count: number): void => {
    // Never backwards: two data centers may answer a moment apart.
    if (shown !== null && count <= shown) return
    const from = shown
    shown = count
    el.classList.add('on')
    if (still) el.textContent = installsCount(count, lang)
    else if (from === null) countUp(el, count, lang)
    else roll(el, installsCount(count, lang))
  }

  const ask = async (): Promise<void> => {
    askedAt = performance.now()
    try {
      const answer = await fetch(INSTALLS_PATH, { signal: AbortSignal.timeout(10_000) })
      const count = answer.ok ? readInstalls(await answer.json()) : null
      if (count !== null) return show(count)
    } catch {
      // As if it had said nothing.
    }
    if (shown === null) show(built)
  }

  const schedule = (): void => {
    clearTimeout(timer)
    if (!visible || document.hidden) return
    timer = window.setTimeout(() => void ask().finally(schedule), Math.max(0, askedAt + POLL_MS - performance.now()))
  }

  setTimeout(() => {
    if (shown === null) show(built)
  }, PATIENCE_MS)
  document.addEventListener('visibilitychange', schedule)
  if (!('IntersectionObserver' in window)) return void ask()
  new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1]!.isIntersecting
    schedule()
  }).observe(el)
}

/** The first showing: up to the count from a little below it, slowing down. */
function countUp(el: HTMLElement, count: number, lang: ReturnType<typeof localeOf>): void {
  // As wide as it is going to be, or the centered line would shiver on the way.
  el.textContent = installsCount(count, lang)
  el.style.minWidth = `${el.getBoundingClientRect().width}px`
  const from = Math.floor(count * 0.85)
  const start = performance.now()
  const step = (now: number): void => {
    // A newer number has taken the place over.
    if (el.dataset.rolled) return
    const t = Math.min(1, Math.max(0, (now - start) / COUNT_UP_MS))
    el.textContent = installsCount(Math.round(from + (count - from) * (1 - (1 - t) ** 4)), lang)
    if (t < 1) requestAnimationFrame(step)
    else el.style.minWidth = ''
  }
  step(start)
}

/** One more: the digits that changed roll up out of the way of the new ones. */
function roll(el: HTMLElement, text: string): void {
  el.dataset.rolled = '1'
  el.style.minWidth = ''
  const old = el.textContent ?? ''
  el.replaceChildren(
    ...[...text].map((char, i) => {
      const before = old[old.length - text.length + i] ?? ''
      if (char === before) return document.createTextNode(char)
      const slot = document.createElement('span')
      slot.className = 'roll'
      const now = document.createElement('span')
      now.textContent = char
      const gone = document.createElement('i')
      gone.textContent = before
      // A reader is told the number, not both halves of the change.
      gone.setAttribute('aria-hidden', 'true')
      slot.append(now, gone)
      const timing = { duration: ROLL_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' } as const
      now.animate([{ transform: 'translateY(100%)', opacity: 0 }, { transform: 'none', opacity: 1 }], timing)
      gone.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0 }], { ...timing, fill: 'both' })
      return slot
    }),
  )
  // Plain text again, so the next change is compared with plain text.
  setTimeout(() => (el.textContent = text), ROLL_MS + 50)
}
