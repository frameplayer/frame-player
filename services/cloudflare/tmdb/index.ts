/**
 * The TMDB proxy on Workers: `services/tmdb` without its memory and its disk.
 * Why there is a proxy at all is written in that service's README.
 *
 * **The cache is the platform's, and it stands in front of this code.** With
 * `cache.enabled` (wrangler.jsonc) a stored answer is returned without running
 * the worker, from the data center nearest the viewer or from the tier above
 * it, and simultaneous requests for one address become one. So everything below
 * is the miss: it is what checks the token, spends the client's budget and
 * talks to TMDB. What is stored and for how long is the two headers of
 * {@link cached}.
 *
 * Nothing is logged here, terms least of all, and `observability` stays off.
 */

import { sameSecret, visitorAddress } from '../visitor.ts'

export interface TmdbEnv {
  /** The TMDB key; the only place it lives. */
  FP_TMDB_KEY: string
  /** When set, requests must carry it as `X-FP-Token`. */
  TMDB_TOKEN?: string
  /** The secret the project's mirror sends beside a viewer's address. */
  TMDB_MIRROR_KEY?: string
  MISSES: RateLimit
}

const API = 'https://api.themoviedb.org'
const IMAGES = 'https://image.tmdb.org/t/p'

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How long the viewer's side may keep a copy. */
const CLIENT_JSON = 30 * MINUTE
const CLIENT_IMAGE = 7 * DAY

/** An image's name is one rendering that never changes; the bound is the license's. */
export const TTL_IMAGE = 30 * DAY

/** Seconds an answer is kept. **None may exceed six months** (the TMDB terms, §1.C). */
export function ttlFor(path: string): number {
  if (path.startsWith('/3/trending/')) return HOUR
  if (path.startsWith('/3/search/')) return 6 * HOUR
  if (path.startsWith('/3/movie/') || path.startsWith('/3/tv/')) return 7 * DAY
  return HOUR
}

const IMAGE = /^\/img\/(w\d{2,4}|h\d{2,4}|original)\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/

const TEXT = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
const plain = (body: string, status: number, headers = {}) =>
  new Response(body + '\n', { status, headers: { ...TEXT, ...headers } })

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plain('Method Not Allowed', 405, { allow: 'GET, HEAD' })
    }
    if (url.pathname === '/health') {
      return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
    }
    const image = url.pathname.startsWith('/img/')
    if (!image && !url.pathname.startsWith('/3/')) return plain('404 page not found', 404)
    if (env.TMDB_TOKEN && !sameSecret(request.headers.get('x-fp-token') ?? '', env.TMDB_TOKEN)) {
      return plain('forbidden', 403)
    }
    const match = image ? IMAGE.exec(url.pathname) : null
    if (image && !match) return plain('bad image path', 400)

    // Only a miss gets this far, so only a miss is counted: an answer from the
    // cache costs TMDB nothing.
    const { success } = await env.MISSES.limit({ key: visitorAddress(request, env.TMDB_MIRROR_KEY) })
    if (!success) return plain('too many requests', 429, { 'retry-after': '1' })

    try {
      return match ? await poster(env, match[1], match[2]) : await metadata(env, url)
    } catch {
      return plain('upstream unavailable', 502)
    }
  },
} satisfies ExportedHandler<TmdbEnv>

async function metadata(env: TmdbEnv, url: URL): Promise<Response> {
  const query = new URLSearchParams(url.searchParams)
  // The client's own, if it sent one, must not be what TMDB is asked with.
  query.delete('api_key')
  query.sort()
  query.set('api_key', env.FP_TMDB_KEY)
  const answer = await upstream(`${API}${url.pathname}?${query}`)
  const kind = answer.headers.get('content-type') ?? 'application/json'
  if (answer.status !== 200) {
    // Passed on and not kept: a 401 is our key and a 429 is a throttle, and
    // neither may outlive its cause.
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'content-type': kind, 'cache-control': 'no-store' },
    })
  }
  return cached(env, answer.body, kind, CLIENT_JSON, ttlFor(url.pathname))
}

async function poster(env: TmdbEnv, size: string, file: string): Promise<Response> {
  const answer = await upstream(`${IMAGES}/${size}/${file}`)
  // Said as it is: the player reads any other failure as "TMDB's CDN is
  // blocked here" and moves every poster to this proxy.
  if (answer.status === 404) return plain('no such image', 404)
  if (answer.status !== 200) return plain('upstream unavailable', 502)
  return cached(env, answer.body, answer.headers.get('content-type') ?? kindOf(file), CLIENT_IMAGE, TTL_IMAGE)
}

function upstream(address: string): Promise<Response> {
  return fetch(address, {
    headers: { 'user-agent': 'FramePlayer-TMDBProxy/1.0' },
    signal: AbortSignal.timeout(20_000),
  })
}

/** An answer to keep: `cache-control` is the viewer's copy, the other header the platform's. */
function cached(env: TmdbEnv, body: BodyInit | null, kind: string, client: number, ttl: number): Response {
  return new Response(body, {
    headers: {
      'content-type': kind,
      'cache-control': `public, max-age=${client}`,
      'cloudflare-cdn-cache-control': `public, max-age=${ttl}`,
      // A stored answer is given out without asking this code about the token,
      // so with one set each token has answers of its own.
      ...(env.TMDB_TOKEN && { vary: 'X-FP-Token' }),
    },
  })
}

function kindOf(file: string): string {
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.webp')) return 'image/webp'
  return 'image/jpeg'
}
