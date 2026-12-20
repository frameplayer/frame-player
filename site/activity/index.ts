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
 */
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
}

/** Reports a day per address. */
const DAILY_LIMIT = 20
/** A report is under 200 bytes. */
const MAX_BODY = 1024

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
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {})
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

async function report(request: Request, env: Env): Promise<Response> {
  const address = request.headers.get('x-client-ip')
  if (!address) return new Response('no address', { status: 400 })
  const text = await readBody(request)
  if (text === null) return new Response('too large', { status: 413 })
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return new Response('bad body', { status: 400 })
  }
  const now = Date.now()
  const r = readReport(body, now)
  if (typeof r === 'string') return new Response(r, { status: 400 })

  const today = new Date(now).toISOString().slice(0, 10)
  const salt = await saltOf(env, today)
  if (!salt) return new Response('not counted', { status: 503 })
  // Only while the day's salt is there: a request that crossed midnight must not write a hash back after
  // the next day's first one has deleted the day.
  const counted = await env.DB.prepare(
    'INSERT INTO seen (day, hash, n) SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM salts WHERE day = ?1) ON CONFLICT (day, hash) DO UPDATE SET n = n + 1 RETURNING n',
  )
    .bind(today, await hash(salt, address))
    .first<{ n: number }>()
  if (!counted) return new Response('not counted', { status: 503 })
  if (counted.n > DAILY_LIMIT) return new Response('too many today', { status: 429 })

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
    return new Response('not found', { status: 404 })
  },
}
