/**
 * How many people use Frame Player 2: the daily activity report
 * (`src-skathi/src/activity.rs`, ROADMAP-v2 V2-25), reached only through the
 * site's worker (`/api/activity`, a service binding — this worker has no
 * address of its own).
 *
 * The player reports at most once in a UTC day it was used, and says itself
 * whether that is its first report of the week and of the month. So daily,
 * weekly and monthly numbers are sums of those answers, and no identifier is
 * needed, sent or kept: two reports cannot be told to be one installation's.
 *
 * What is kept is sums only: a row per day, platform, version and age, and how
 * many reports fell into it. No report is stored as it came.
 *
 * What is not kept: the address. As the feedback worker, the day's limit counts
 * a salted hash of it, the salt random per UTC day and deleted with the day's
 * counts the first time the next day's is made. The limit is well over one,
 * because a household or a provider's shared address is many players.
 *
 * Read with `bun run activity` (activity/read.ts), with the owner's login.
 *
 * Its crash reports come here too (`/api/crash`, `src-skathi/src/crash.rs`,
 * ROADMAP-v2 V2-24), for the same salt and the same kind of limit. None is
 * kept: one of the known shape (crash.ts) is handed to Sentry with the DSN,
 * which only this worker has, and the address it came from is not in it.
 */
import { envelope, readCrash, readDsn } from './crash.ts'
import { readReport } from './report.ts'

interface D1Statement {
  bind(...values: unknown[]): D1Statement
  first<T>(): Promise<T | null>
  run(): Promise<unknown>
}

interface Env {
  DB: {
    prepare(sql: string): D1Statement
    batch(statements: D1Statement[]): Promise<unknown>
  }
  /** Where crash reports go (a secret, set by site.yml). Unset, none is taken and the player keeps its own. */
  SENTRY_DSN?: string
}

/** Reports a day per address, and crashes a day per address. */
const DAILY_LIMIT = 20
/** A report is under 200 bytes. */
const MAX_BODY = 1024
/** A crash is a hundred addresses and the libraries they are in. */
const MAX_CRASH = 32 * 1024
/** Crashes a day from everybody: Sentry's plan is 5,000 a month, and a flood must not spend it in a day. */
const DAILY_CRASHES = 500

async function hash(salt: string, address: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${address}`))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Today's salt, made by the day's first request, which also drops the days before. */
async function saltOf(env: Env, today: string): Promise<string | null> {
  const read = () => env.DB.prepare('SELECT salt FROM salts WHERE day = ?').bind(today).first<{ salt: string }>()
  const row = await read()
  if (row) return row.salt
  await env.DB.batch([
    env.DB.prepare('DELETE FROM seen WHERE day < ?').bind(today),
    env.DB.prepare('DELETE FROM salts WHERE day < ?').bind(today),
    env.DB.prepare('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)').bind(today, crypto.randomUUID()),
  ])
  // Two first requests of a day race to make the salt; both read the winner's.
  return (await read())?.salt ?? null
}

/** The body's text, or null past the cap: counted as it arrives, so a large one is never held whole. */
async function readBody(request: Request, max: number): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

/** The request's JSON and its sender, or the answer to one that has not both. */
async function open(request: Request, max: number): Promise<{ body: unknown; address: string } | Response> {
  const address = request.headers.get('x-client-ip')
  if (!address) return new Response('no address', { status: 400 })
  const text = await readBody(request, max)
  if (text === null) return new Response('too large', { status: 413 })
  try {
    return { body: JSON.parse(text), address }
  } catch {
    return new Response('bad body', { status: 400 })
  }
}

/**
 * One more of `key` today, and how many that makes. Null when it was not
 * counted: only while the day's salt is there, since a request that crossed
 * midnight must not write a hash back after the next day's first one has
 * deleted the day.
 */
async function count(env: Env, today: string, key: string): Promise<number | null> {
  const row = await env.DB.prepare(
    'INSERT INTO seen (day, hash, n) SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM salts WHERE day = ?1) ON CONFLICT (day, hash) DO UPDATE SET n = n + 1 RETURNING n',
  )
    .bind(today, key)
    .first<{ n: number }>()
  return row?.n ?? null
}

/** The answer to one over its limits, or null: each is a prefix of the hash's input and a number a day. */
async function limited(env: Env, today: string, address: string, limits: { of: string; max: number }): Promise<Response | null> {
  const salt = await saltOf(env, today)
  const n = salt && (await count(env, today, await hash(salt, `${limits.of}${address}`)))
  if (!n) return new Response('not counted', { status: 503 })
  return n > limits.max ? new Response('too many today', { status: 429 }) : null
}

async function crash(request: Request, env: Env): Promise<Response> {
  const dsn = readDsn(env.SENTRY_DSN ?? '')
  if (!dsn) return new Response('not taken', { status: 503 })
  const got = await open(request, MAX_CRASH)
  if (got instanceof Response) return got
  const r = readCrash(got.body)
  if (typeof r === 'string') return new Response(r, { status: 400 })

  const today = new Date().toISOString().slice(0, 10)
  const over = await limited(env, today, got.address, { of: 'crash:', max: DAILY_LIMIT })
  if (over) return over
  // After the address's own limit, so that one sender cannot spend everybody's.
  const all = await count(env, today, 'crashes')
  if (!all) return new Response('not counted', { status: 503 })
  if (all > DAILY_CRASHES) return new Response('too many today', { status: 429 })

  const res = await fetch(dsn.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-sentry-envelope', 'x-sentry-auth': dsn.auth },
    body: envelope(r),
  }).catch(() => null)
  if (res?.ok) return new Response(null, { status: 204 })
  // An event Sentry will not take is not one it takes tomorrow: refused, or the player would keep it for good.
  if (res && [400, 413, 422].includes(res.status)) return new Response('refused', { status: 400 })
  // Over Sentry's own limit, or down: the player keeps the report and sends it another day.
  console.error(`sentry: ${res?.status ?? 'no answer'}`)
  return new Response('not passed on', { status: 503 })
}

async function report(request: Request, env: Env): Promise<Response> {
  const got = await open(request, MAX_BODY)
  if (got instanceof Response) return got
  const now = Date.now()
  const r = readReport(got.body, now)
  if (typeof r === 'string') return new Response(r, { status: 400 })

  const today = new Date(now).toISOString().slice(0, 10)
  const over = await limited(env, today, got.address, { of: '', max: DAILY_LIMIT })
  if (over) return over

  const [first, week, month] = [r.first, r.newWeek, r.newMonth].map(Number)
  await env.DB.prepare(
    `INSERT INTO activity (day, platform, version, age, active, firsts, new_week, new_month)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT (day, platform, version, age) DO UPDATE SET
       active = active + 1, firsts = firsts + excluded.firsts,
       new_week = new_week + excluded.new_week, new_month = new_month + excluded.new_month`,
  )
    .bind(r.day, r.platform, r.version, r.age, first, week, month)
    .run()
  return new Response(null, { status: 204 })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/report' && request.method === 'POST') return report(request, env)
    if (url.pathname === '/crash' && request.method === 'POST') return crash(request, env)
    return new Response('not found', { status: 404 })
  },
}
