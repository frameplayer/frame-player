/** What the page at `/plugins/<id>/install` knows when it has to decide (scripts/plugin-open.ts). */
export interface Arrival {
  /** The navigation's type (`PerformanceNavigationTiming.type`). */
  type: string
  /** Where the reader came from (`document.referrer`), and the page itself. */
  referrer: string
  here: string
  userAgent: string
  /** `navigator.maxTouchPoints`: an iPad says it is a Mac, and no Mac has a touch screen. */
  touch: number
}

/**
 * Whether the page opens the player by itself. Not for a reader who comes back to it, or only changes its language:
 * they were asked already. Not on a phone or a tablet, where there is no player, and Safari answers an unknown scheme with an
 * error. The button is there in every case.
 */
export function opensItself({ type, referrer, here, userAgent, touch }: Arrival): boolean {
  if (type === 'back_forward') return false
  if (/Android|iPhone|iPad|iPod|Mobile/.test(userAgent)) return false
  if (/Macintosh/.test(userAgent) && touch > 1) return false
  // A page loaded again keeps the referrer it had.
  if (type === 'reload' || !referrer) return true
  const [from, at] = [new URL(referrer), new URL(here)]
  /* `/ru/plugins/<id>/install` and `/plugins/<id>/install` are one page. */
  const page = (url: URL) => url.pathname.replace(/^\/[a-z]{2}(?=\/plugins\/)/, '')
  return from.origin !== at.origin || page(from) !== page(at)
}
