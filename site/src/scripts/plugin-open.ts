/*
  Presses the button of `/plugins/<id>/install` (views/PluginGo.astro) as the page comes up, once, when
  `opensItself` says so. A tab opened behind another, or loaded ahead of the press, waits until it is in sight: a
  question of the browser about a page nobody looks at would not be understood.
*/
import { opensItself } from '../plugin-open.ts'

export function initPluginOpen(): void {
  const button = document.querySelector<HTMLAnchorElement>('[data-open-player]')
  if (!button) return
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  const arrival = { type: entry?.type ?? 'navigate', referrer: document.referrer, here: location.href, userAgent: navigator.userAgent, touch: navigator.maxTouchPoints }
  if (button.dataset.pressed !== undefined || !opensItself(arrival)) return
  const open = () => {
    if (document.visibilityState !== 'visible') return
    document.removeEventListener('visibilitychange', open)
    if (button.dataset.pressed === undefined) location.href = button.href
  }
  document.addEventListener('visibilitychange', open)
  open()
}
