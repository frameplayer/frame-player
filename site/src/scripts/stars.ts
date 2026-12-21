/**
 * The GitHub stars on the page, and the one time it asks for one.
 *
 * The number in the markup is the build's and is true, only older; the current
 * one replaces it when the worker answers, and version 2's arch of stars with it.
 */
import { installsCount } from '../installs.ts'
import { localeOf } from '../i18n/locales.ts'
import { STARS_PATH, readStars, arch } from '../stars.ts'

const KEY = 'fp-star-ask'
/** The browser's own sign of the download comes first. */
const AFTER_CLICK_MS = 900

export async function initStars(): Promise<void> {
  initAsk()
  let stars: number | null = null
  try {
    const answer = await fetch(STARS_PATH, { signal: AbortSignal.timeout(10_000) })
    stars = answer.ok ? readStars(await answer.json()) : null
  } catch {
    // The number of the build stays.
  }
  if (stars === null) return
  const text = installsCount(stars, localeOf(location.pathname))
  for (const el of document.querySelectorAll('[data-stars]')) el.textContent = text
  for (const el of document.querySelectorAll<SVGElement>('[data-arch]')) {
    if (el.dataset.count === String(stars)) continue
    el.dataset.count = String(stars)
    el.innerHTML = arch(stars, el.dataset.arch === 'phone' ? 'phone' : 'wide')
  }
}

/** Once per browser, after an installer's link has been followed (StarAsk.astro). */
function initAsk(): void {
  const ask = document.querySelector<HTMLElement>('[data-star-ask]')
  if (!ask) return
  let done = false
  try {
    done = localStorage.getItem(KEY) !== null
  } catch {
    // Without storage it is once per page.
  }
  const close = (): void => {
    ask.hidden = true
  }
  ask.querySelector('[data-star-close]')?.addEventListener('click', close)
  ask.querySelector('a')?.addEventListener('click', close)

  document.addEventListener('click', (e) => {
    if (done || !(e.target instanceof Element)) return
    if (!e.target.closest('a[data-rybbit-event="download"], a[data-rybbit-event="download_v2"]')) return
    done = true
    try {
      localStorage.setItem(KEY, '1')
    } catch {
      // As above.
    }
    setTimeout(() => {
      // Both stand at the foot of the screen; this one was just earned.
      for (const hint of document.querySelectorAll<HTMLElement>('[data-lang-hint]')) hint.hidden = true
      ask.hidden = false
    }, AFTER_CLICK_MS)
  })
}
