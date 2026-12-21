/**
 * The repository's GitHub stars, shared by the pages and the site's worker.
 *
 * A page carries the count of its build and asks `/api/stars` for the current
 * one (scripts/stars.ts). A visitor's browser never asks GitHub itself.
 */
export const STARS_PATH = '/api/stars'

/** GitHub's own record of the repository; `stargazers_count` is the number. */
export const REPO_API = 'https://api.github.com/repos/frameplayer/frame-player'

/** What a build that can ask nobody shows: the count when this was written. */
const STARS_BASE = 145

const count = (n: unknown): number | null => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null)

/** The count out of the worker's answer, or null when it is not one. */
export const readStars = (answer: unknown): number | null => count((answer as { stars?: unknown } | null)?.stars)

/** The count out of GitHub's answer, or null when it is not one. */
export const readRepoStars = (answer: unknown): number | null =>
  count((answer as { stargazers_count?: unknown } | null)?.stargazers_count)

/**
 * The count as the site is built. GitHub first, with the workflow's token where
 * there is one (`GITHUB_TOKEN`, site.yml): without it a runner shares its
 * address's sixty questions an hour with strangers. Then the production site.
 */
let asked: Promise<number> | undefined
export function starsAtBuild(): Promise<number> {
  if (import.meta.env?.DEV) return Promise.resolve(STARS_BASE)
  const ask = (url: string, read: (answer: unknown) => number | null, headers?: Record<string, string>) =>
    fetch(url, { headers, signal: AbortSignal.timeout(5000) })
      .then(async (r) => (r.ok ? read(await r.json()) : null))
      .catch(() => null)
  const token = process.env.GITHUB_TOKEN
  asked ??= ask(REPO_API, readRepoStars, token ? { authorization: `Bearer ${token}` } : undefined)
    .then((n) => n ?? ask(`https://frameplayer.app${STARS_PATH}`, readStars))
    .then((n) => n ?? STARS_BASE)
  return asked
}

/**
 * Version 2's sky: one spark for each star, no more and no fewer, around the
 * words in the middle. The places follow the R2 sequence, which stays even at
 * any count and never moves the sparks already there when one is added.
 *
 * In shares of the box, so that every spark is on the screen whatever its
 * width. On a phone the words take the whole width and the sparks keep above
 * and below them; the page draws both skies and CSS shows one.
 */
export function sky(stars: number, layout: 'wide' | 'phone'): string {
  const sparks: string[] = []
  for (let i = 1; sparks.length < stars; i++) {
    const x = (i * 0.7548776662466927) % 1
    const y = (i * 0.5698402909980532) % 1
    const dx = (x - 0.5) / 0.37
    const dy = (y - 0.5) / 0.31
    if (layout === 'wide' ? dx * dx + dy * dy < 1 : Math.abs(dy) < 1) continue
    // Three sizes, in an order the eye does not find.
    const size = Math.floor(((i * 0.6180339887498949) % 1) * 3)
    sparks.push(`<use href="#v2-spark-${size}" x="${(2 + x * 96).toFixed(1)}%" y="${(3 + y * 94).toFixed(1)}%"/>`)
  }
  return sparks.join('')
}
