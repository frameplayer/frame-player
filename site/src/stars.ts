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
 * Version 2's arch of stars over the words, in its own units: half an ellipse
 * the stars gather along, thinning towards its two ends. `rx` and `ry` are the
 * ellipse's, `top` its highest point, `end` how far round it goes on either
 * side (radians), `spread` how far a star strays from it.
 */
export const ARCH = {
  wide: { width: 1240, height: 460, rx: 575, ry: 372, top: 84, end: 1.36, spread: 27, size: 1 },
  phone: { width: 390, height: 200, rx: 235, ry: 235, top: 72, end: 0.88, spread: 20, size: 0.82 },
} as const
export type ArchLayout = keyof typeof ARCH

/** The arch's middle line, `a` radians from its top; with it, the way out of the ellipse. */
function onArch(layout: ArchLayout, a: number): { x: number; y: number; nx: number; ny: number } {
  const { width, rx, ry, top } = ARCH[layout]
  const nx = Math.sin(a) / rx
  const ny = -Math.cos(a) / ry
  const n = Math.hypot(nx, ny)
  return { x: width / 2 + Math.sin(a) * rx, y: top + ry - Math.cos(a) * ry, nx: nx / n, ny: ny / n }
}

/** A stretch of the middle line as a path, for the glow behind the stars; `share` of the whole arch. */
export function archPath(layout: ArchLayout, share: number): string {
  const { rx, ry, end } = ARCH[layout]
  const at = (a: number) => { const p = onArch(layout, a); return `${p.x.toFixed(1)} ${p.y.toFixed(1)}` }
  return `M${at(-end * share)}A${rx} ${ry} 0 0 1 ${at(end * share)}`
}

/**
 * The stars themselves: one mark for each star of the project, no more and no
 * fewer — most of them points and small sparks, a few bright ones with a glow.
 *
 * Each is the farthest from its neighbours of four places drawn at random, so
 * they neither clump nor fall into rows. The draw is seeded and goes star by
 * star: one more star is added to the arch and moves none of the others. Past
 * a few hundred they grow finer, or the arch would close into a stripe.
 */
export function arch(stars: number, layout: ArchLayout): string {
  const { width, height, end, spread, size } = ARCH[layout]
  let seed = 20261221
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647
  const normal = (): number => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
  /** From 1 at the top of the arch to about a quarter at its ends. */
  const density = (t: number): number => 1 - 0.72 * Math.abs(t) ** 2.4
  const place = (): [number, number, number] => {
    for (;;) {
      const t = random() * 2 - 1
      const p = onArch(layout, t * end)
      const off = normal() * spread * (1 - 0.35 * Math.abs(t))
      const x = p.x + p.nx * off
      const y = p.y + p.ny * off
      if (random() < density(t) && x > 7 && x < width - 7 && y > 7 && y < height - 7) return [x, y, t]
    }
  }

  const fine = size * Math.min(1, (300 / stars) ** 0.3)
  const placed: [number, number, number][] = []
  const marks: string[] = []
  for (let i = 0; i < stars; i++) {
    // The latest few hundred are neighbours enough, and keep thousands of stars cheap.
    const near = placed.slice(-400)
    let best = place()
    let room = -1
    for (let k = 0; k < 4; k++) {
      const spot = k === 0 ? best : place()
      const free = near.reduce((d, q) => Math.min(d, (q[0] - spot[0]) ** 2 + (q[1] - spot[1]) ** 2), Infinity)
      if (free > room) [best, room] = [spot, free]
    }
    placed.push(best)

    const at = `${best[0].toFixed(1)} ${best[1].toFixed(1)}`
    const faint = 0.55 + 0.45 * density(best[2])
    const kind = random()
    const hot = random() < 0.36 ? ' class="hot"' : ''
    const mark = (id: string, r: number, look: string, opacity: number) =>
      `<use href="#v2-${id}" transform="translate(${at})scale(${(r * fine).toFixed(2)})"${look} opacity="${(opacity * faint).toFixed(2)}"/>`
    if (kind < 0.42) marks.push(mark('dot', 1 + random() * 0.9, hot, 0.55 + random() * 0.4))
    else if (kind < 0.93) marks.push(mark('spark', 3.4 + random() * 3.6, hot, 0.75 + random() * 0.25))
    else {
      const r = 8.5 + random() * 4.5
      marks.push(mark('glow', r * 2, '', 0.5) + mark('spark', r, ' class="hot"', 1))
    }
  }
  return marks.join('')
}
