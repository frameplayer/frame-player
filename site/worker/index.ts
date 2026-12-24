/**
 * The addresses of the site that are not files. Everything else — the pages,
 * their Markdown twins, the pictures — is served by the static assets without
 * running this worker (`run_worker_first` in wrangler.jsonc), so the pages stay
 * up, and cost nothing, when the account is over its limit for workers.
 *
 * `/s/*` is the page counter's own address (src/analytics.ts), forwarded to
 * Rybbit — see {@link counter}. `/api/install` goes to the installation
 * counter and `/api/installs` says the current number — see {@link installs}.
 * `/api/stars` is the repository's GitHub stars — see {@link currentStars}.
 * `/api/feedback` is a report or a request sent from the player, which goes to
 * the feedback worker — see {@link feedback}. `/api/activity` is the v2
 * player's daily report that it was used, and `/api/crash` what broke in it —
 * see {@link activity}. `/download/*` redirects to the
 * GitHub Release or the update bucket by the visitor's country, and
 * `/api/update-source` tells the v2 player the same choice — see
 * {@link download} and {@link updateSource}.
 */
import { ANALYTICS_PREFIX, RYBBIT_UPSTREAM } from '../src/analytics.ts'
import { INSTALLS_PATH, readInstalls } from '../src/installs.ts'
import { REPO_API, STARS_PATH, readRepoStars } from '../src/stars.ts'
import { DOWNLOAD_TARGETS, downloadTarget, firstSource, type DownloadTargets, type UpdateSource } from '../src/update-source.ts'

interface Env {
  ASSETS: { fetch: (request: Request | string | URL) => Promise<Response> }
  INSTALLS: { fetch: (request: Request | string | URL, init?: RequestInit) => Promise<Response> }
  FEEDBACK: { fetch: (request: Request | string | URL, init?: RequestInit) => Promise<Response> }
  ACTIVITY: { fetch: (request: Request | string | URL, init?: RequestInit) => Promise<Response> }
  /** The secret the site's mirror sends beside a visitor's address (`wrangler secret put MIRROR_KEY`); unset, no mirror is believed. */
  MIRROR_KEY?: string
}

/** Equal strings, compared in time that does not depend on where they differ. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/**
 * The visitor's address, for every limit, count and forward that needs one.
 *
 * `cf-connecting-ip` is the address that reached Cloudflare, which for a
 * visitor who came by the mirror — a proxy for networks that cut connections to
 * Cloudflare, forwarding here under the site's own name — is the mirror's one
 * address for all of them. The mirror names the visitor in
 * `x-frame-player-visitor-ip` and proves it is the mirror with
 * `x-frame-player-mirror-key`; both are believed only when the key matches
 * `MIRROR_KEY`, and the address only when it is one.
 */
function visitorAddress(request: Request, env: Env): string | null {
  if (viaMirror(request, env)) {
    const visitor = (request.headers.get('x-frame-player-visitor-ip') ?? '').trim()
    if (/^[0-9a-f:.]{2,45}$/i.test(visitor) && (visitor.includes('.') || visitor.includes(':'))) return visitor
  }
  return request.headers.get('cf-connecting-ip')
}

/** Did this request come by the mirror? Only a matching key says so. */
function viaMirror(request: Request, env: Env): boolean {
  const sent = request.headers.get('x-frame-player-mirror-key')
  return Boolean(env.MIRROR_KEY && sent !== null && sameSecret(sent, env.MIRROR_KEY))
}

/** The visitor's first download source (`update-source.ts`), from the country Cloudflare saw. */
function sourceOf(request: Request, env: Env): UpdateSource {
  const country = (request as Request & { cf?: { country?: string } }).cf?.country
  return firstSource(country, viaMirror(request, env))
}

/**
 * Not stored anywhere on the way: the answer depends on the asker's country,
 * which no request header carries for a cache to key on.
 */
const BY_COUNTRY = { 'cache-control': 'no-store' }

/**
 * `GET /api/update-source` → `{"first":"github"}` or `{"first":"bucket"}`.
 * The v2 player asks before it downloads an update and tries that source
 * first. The shape is a contract with the player — change it in both or not at all.
 */
function updateSource(request: Request, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify({ first: sourceOf(request, env) }), {
    headers: { 'content-type': 'application/json', ...BY_COUNTRY },
  })
}

/** The build's targets, read once per isolate — they change only with a deploy. */
let targetsCache: Promise<DownloadTargets | null> | null = null

function downloadTargets(request: Request, env: Env): Promise<DownloadTargets | null> {
  targetsCache ??= env.ASSETS.fetch(new URL(DOWNLOAD_TARGETS, request.url))
    .then((res) => (res.ok ? (res.json() as Promise<DownloadTargets>) : null))
    .catch(() => null)
    .then((targets) => {
      if (targets === null) targetsCache = null
      return targets
    })
  return targetsCache
}

/**
 * `/download/*`: the installer from wherever this visitor gets it first. An
 * address the build wrote no targets for — or a build that wrote none — goes on
 * to the assets, whose `_redirects` send everybody to the release.
 */
async function download(request: Request, env: Env, path: string): Promise<Response | null> {
  const targets = await downloadTargets(request, env)
  const target = targets && downloadTarget(targets, path, sourceOf(request, env))
  if (!target) return null
  return new Response(null, { status: 302, headers: { location: target, ...BY_COUNTRY } })
}

/** Workers add `cf` to `fetch`; the DOM types do not know it. */
type EdgeFetch = (
  input: string,
  init: RequestInit & { cf?: { cacheEverything: boolean; cacheTtl?: number; cacheTtlByStatus?: Record<string, number> } },
) => Promise<Response>

/** Connection headers, which by definition are never forwarded. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']

/**
 * What may be forwarded, and for how long the edge keeps the answer (Rybbit's
 * own guidance: the script an hour, the site's config five minutes, events
 * never). The list is closed on purpose: session replay, `identify` and the
 * feature flags are not on it, so a call to any of them from this site ends in
 * a 404 here rather than in a promise somebody has to keep.
 */
function routeOf(path: string): { method: 'GET' | 'POST'; ttl: number } | null {
  if (path === 'script.js') return { method: 'GET', ttl: 3600 }
  if (path === 'track') return { method: 'POST', ttl: 0 }
  if (/^site\/tracking-config\/[\w-]{1,64}$/.test(path)) return { method: 'GET', ttl: 300 }
  return null
}

/** The only query keys that reach Rybbit: the channel is read from these and the referrer's host. */
const MARKS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']

/**
 * An event before it leaves: the query string cut down to `utm_*`, the
 * referrer to its origin.
 *
 * The script sends `location.search` whole, and with it the click ids —
 * `fbclid`, `gclid`, `trk` — each the number of one particular click by which
 * an ad platform knows its user; in the dashboard it would sit as a raw string
 * forever. A referrer such as `l.facebook.com/l.php?u=…&h=…` carries the same
 * kind of token in its path, and Rybbit reads the channel from the host alone.
 *
 * A body that does not parse as an object goes on untouched: Rybbit rejects it
 * itself, and a second validator here would be invention.
 */
function scrub(body: string): string {
  let event: unknown
  try {
    event = JSON.parse(body)
  } catch {
    return body
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return body
  const fields = event as Record<string, unknown>
  if (typeof fields.querystring === 'string') {
    const kept = new URLSearchParams()
    for (const [key, value] of new URLSearchParams(fields.querystring)) {
      if (MARKS.includes(key.toLowerCase())) kept.append(key, value)
    }
    const query = kept.toString()
    fields.querystring = query === '' ? '' : `?${query}`
  }
  if (typeof fields.referrer === 'string' && fields.referrer !== '') {
    try {
      fields.referrer = `${new URL(fields.referrer).origin}/`
    } catch {
      fields.referrer = ''
    }
  }
  return JSON.stringify(fields)
}

/**
 * `/s/*` → Rybbit.
 *
 * The visitor's address travels as `X-Forwarded-For` — without it every
 * visitor is one visitor in the worker's datacenter, since Rybbit counts
 * sessions by address and browser rather than by a cookie — and the site's
 * settings in Rybbit must have **First-Party Proxy** on, or it believes the
 * network's topology over the header. The rest of the browser's headers go as
 * they came: bot filtering reads them. Cookies do not: there are none of ours
 * on this domain, and the edge's own are nothing the counter needs.
 */
async function counter(request: Request, env: Env, path: string): Promise<Response> {
  const route = routeOf(path)
  if (route === null) return new Response('not found', { status: 404 })
  if (request.method !== route.method) {
    return new Response('method not allowed', { status: 405, headers: { allow: route.method } })
  }

  const headers = new Headers(request.headers)
  // The length goes too: `scrub` rewrites the body, and the old one would lie.
  /* The mirror's own headers stop here: its key is ours, not Rybbit's. */
  for (const name of [...HOP_BY_HOP, 'host', 'cookie', 'content-length', 'x-frame-player-mirror-key', 'x-frame-player-visitor-ip']) {
    headers.delete(name)
  }
  const visitor = visitorAddress(request, env)
  if (visitor !== null) headers.set('x-forwarded-for', visitor)

  const url = new URL(request.url)
  const upstream = await (fetch as EdgeFetch)(`${RYBBIT_UPSTREAM}/${path}${url.search}`, {
    method: request.method,
    headers,
    body: route.method === 'POST' ? scrub(await request.text()) : null,
    ...(route.ttl > 0 ? { cf: { cacheEverything: true, cacheTtl: route.ttl } } : {}),
  })

  const response = new Response(upstream.body, upstream)
  /* Their edge's headers stay theirs: network reports would be sent to their
     collector under our name, `alt-svc` would advertise their protocols for our
     domain, and CORS has nothing to allow on a same-origin request. */
  for (const name of ['report-to', 'nel', 'alt-svc', 'access-control-allow-origin', 'set-cookie']) {
    response.headers.delete(name)
  }
  response.headers.set('cache-control', route.ttl > 0 ? `public, max-age=${route.ttl}` : 'no-store')
  return response
}

/** How long one isolate trusts the count it last read: the page asks every twenty seconds. */
const INSTALLS_TTL_MS = 10 * 1000

/** The count last read, null when it could not be; `at` is when somebody last went to ask. */
const installsCache: { count: number | null; at: number } = { count: null, at: 0 }

/**
 * `GET /api/installs`: the current count, for the hero (src/scripts/installs.ts).
 *
 * The counter behind it is one object that also takes the players' reports, so
 * an isolate asks it once in {@link INSTALLS_TTL_MS}, answered or not: readers
 * must not crowd out a first launch. Whoever comes while one is asking gets the
 * count from before and does not wait for an answer that belongs to another
 * request, which a worker may never see.
 */
async function currentInstalls(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers: { allow: 'GET' } })
  const now = Date.now()
  if (now - installsCache.at >= INSTALLS_TTL_MS) {
    installsCache.at = now
    const count = await env.INSTALLS.fetch('https://installs/count')
      .then(async (res) => (res.ok ? readInstalls(await res.json()) : null))
      .catch(() => null)
    // An old count is better than none, and a slow answer must not replace the one asked for after it.
    if (count !== null && installsCache.at === now) installsCache.count = count
  }
  const headers = { 'cache-control': 'no-store' }
  const installs = installsCache.count
  // The page has the number of its build.
  if (installs === null) return new Response('unavailable', { status: 503, headers })
  return Response.json({ installs }, { headers })
}

/**
 * `GET /api/stars`: the repository's GitHub stars (src/scripts/stars.ts).
 *
 * GitHub is asked at most once an hour per data center, whoever comes, and is
 * told nothing about them. It allows an address sixty questions an hour, and a
 * worker shares its address with strangers: a refusal is kept for five minutes,
 * and until the next answer the page has the number of its build.
 */
async function currentStars(request: Request): Promise<Response> {
  if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers: { allow: 'GET' } })
  const stars = await (fetch as EdgeFetch)(REPO_API, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'frameplayer.app' },
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 3600, '300-599': 300 } },
  })
    .then(async (res) => (res.ok ? readRepoStars(await res.json()) : null))
    .catch(() => null)
  if (stars === null) return new Response('unavailable', { status: 503, headers: { 'cache-control': 'no-store' } })
  return Response.json({ stars }, { headers: { 'cache-control': 'public, max-age=600' } })
}

/**
 * The installation count, the way in.
 *
 * `POST /api/install` is the player's one report of its first launch
 * (`src-tauri/src/install_count.rs`). It goes on to the counter with the
 * sender's address in `x-client-ip` — the counter keeps a salted hash of it for
 * the rest of the day and nothing longer — and with nothing else of the
 * request's: the body is re-encoded from the one field the counter reads.
 */
async function installs(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } })
  }
  const address = visitorAddress(request, env)
  if (address === null) return new Response('no address', { status: 400 })
  let platform: unknown = null
  try {
    platform = ((await request.json()) as { platform?: unknown }).platform
  } catch {
    return new Response('bad body', { status: 400 })
  }
  const res = await env.INSTALLS.fetch('https://installs/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-ip': address },
    body: JSON.stringify({ platform }),
  })
  return new Response(null, { status: res.status, headers: { 'cache-control': 'no-store' } })
}

/**
 * `POST /api/feedback`: a problem report or a feature request from the player
 * (feedback/index.ts). As with the installation count, the feedback worker gets
 * the sender's address in `x-client-ip` for the day's rate limit, and of the
 * request only its body and the two headers that say how to read it.
 */
async function feedback(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } })
  }
  const address = visitorAddress(request, env)
  if (address === null) return new Response('no address', { status: 400 })
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-client-ip': address }
  const encoding = request.headers.get('content-encoding')
  if (encoding) headers['content-encoding'] = encoding
  const length = request.headers.get('content-length')
  if (length) headers['content-length'] = length
  const res = await env.FEEDBACK.fetch('https://feedback/submit', { method: 'POST', headers, body: request.body })
  return new Response(res.body, {
    status: res.status,
    headers: { 'content-type': res.headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-store' },
  })
}

/**
 * `POST /api/activity`: the v2 player was used today, and `POST /api/crash`:
 * what broke in it (activity/index.ts). As with the installation count, the
 * worker behind them gets the sender's address in `x-client-ip` for the day's
 * limit, and of the request only its body.
 */
async function activity(request: Request, env: Env, path: 'report' | 'crash', max: number): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } })
  }
  const address = visitorAddress(request, env)
  if (address === null) return new Response('no address', { status: 400 })
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-client-ip': address }
  // Refused here when it says it is large; the worker behind measures what arrives.
  if (Number(request.headers.get('content-length') ?? '0') > max) return new Response('too large', { status: 413 })
  const res = await env.ACTIVITY.fetch(`https://activity/${path}`, { method: 'POST', headers, body: request.body })
  return new Response(res.body, { status: res.status, headers: { 'cache-control': 'no-store' } })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith(ANALYTICS_PREFIX)) return counter(request, env, url.pathname.slice(ANALYTICS_PREFIX.length))
    if (url.pathname === INSTALLS_PATH) return currentInstalls(request, env)
    if (url.pathname === STARS_PATH) return currentStars(request)
    if (url.pathname === '/api/install') return installs(request, env)
    if (url.pathname === '/api/feedback') return feedback(request, env)
    if (url.pathname === '/api/activity') return activity(request, env, 'report', 1024)
    if (url.pathname === '/api/crash') return activity(request, env, 'crash', 32 * 1024)
    if (url.pathname === '/api/update-source') return updateSource(request, env)
    if (url.pathname.startsWith('/download/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const redirect = await download(request, env, url.pathname)
      if (redirect) return redirect
    }

    // An address with no file behind it may still arrive here: the assets answer with the 404 page.
    return env.ASSETS.fetch(request)
  },
}
