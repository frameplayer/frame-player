/**
 * The same questions to two metadata proxies, with the answers compared.
 *
 *   node conformance/tmdb.ts http://127.0.0.1:8090 https://tmdb.example
 *
 * The first is the reference (the Go service), the second the Worker. Both ask
 * TMDB with the same key, so a body that differs is a difference between them,
 * or TMDB changing its mind in the same second: a list that moved is asked for
 * again before it counts.
 */

import assert from 'node:assert/strict'

const [reference, worker] = (process.argv.slice(2) as string[]).map((a) => a.replace(/\/$/, ''))
if (!reference || !worker) {
  console.error('usage: node conformance/tmdb.ts <reference> <worker>')
  process.exit(2)
}

interface Answer {
  status: number
  type: string | null
  cache: string | null
  body: unknown
  bytes: number
  edge: string | null
}

/**
 * A picture is compared by its size: TMDB's CDN recompresses one some time
 * after it is first asked for, so the same address has two sets of bytes.
 */
function dimensions(jpeg: Buffer): string {
  for (let i = 2; i < jpeg.length; i += 2 + jpeg.readUInt16BE(i + 2)) {
    const marker = jpeg.readUInt16BE(i)
    if (marker === 0xffc0 || marker === 0xffc2) return `${jpeg.readUInt16BE(i + 7)}×${jpeg.readUInt16BE(i + 5)}`
  }
  return 'not a picture'
}

async function ask(base: string, path: string, init: RequestInit = {}): Promise<Answer> {
  const r = await fetch(base + path, init)
  const raw = Buffer.from(await r.arrayBuffer())
  const type = r.headers.get('content-type')
  let body: unknown = raw.toString('base64')
  if (type?.startsWith('application/json')) body = JSON.parse(raw.toString('utf8'))
  else if (type === 'image/jpeg') body = dimensions(raw)
  else if (type?.startsWith('text/')) body = raw.toString('utf8').trim()
  // An uncached answer has no `cache-control` from Go and `no-store` from the
  // Worker, whose platform would otherwise make up a lifetime for it.
  const cache = r.headers.get('cache-control')
  return { status: r.status, type, cache: cache === 'no-store' ? null : cache, body, bytes: raw.length, edge: r.headers.get('cf-cache-status') }
}

const languages = ['ru-RU', 'en-US', 'zh-CN']
const paths = languages.flatMap((l) => [
  `/3/trending/all/week?language=${l}`,
  `/3/search/multi?query=dune&language=${l}&page=1&include_adult=false`,
  `/3/search/multi?query=${encodeURIComponent('Ёлки & "друзья" 100%')}&language=${l}`,
  `/3/movie/438631?language=${l}`,
  `/3/movie/438631?append_to_response=external_ids,credits&language=${l}`,
  `/3/tv/1396?language=${l}`,
  `/3/tv/1396/season/1?language=${l}`,
  `/3/configuration?language=${l}`,
])

const refusals = [
  '/3/movie/999999999?language=en-US',
  '/3/nothing/here',
  '/elsewhere',
  '/',
  '/img/w342/../../etc/passwd',
  '/img/w342/.hidden.jpg',
  '/img/huge/a.jpg',
  '/img/w342/a%2Fb.jpg',
  '/img/w342/doesnotexist00000000000000000.jpg',
]

let failed = 0
async function compare(path: string, init?: RequestInit) {
  const name = `${init?.method ?? 'GET'} ${path}`
  for (let attempt = 1; ; attempt++) {
    const [a, b] = await Promise.all([ask(reference, path, init), ask(worker, path, init)])
    try {
      assert.deepEqual({ ...b, edge: null, bytes: 0 }, { ...a, edge: null, bytes: 0 })
      console.log(`✔ ${name.slice(0, 100)} ${a.status} ${a.bytes} B (${b.edge ?? '—'})`)
      return
    } catch (err) {
      if (attempt < 3) continue
      failed += 1
      console.log(`✖ ${name}\n${(err as Error).message.slice(0, 1200)}`)
      return
    }
  }
}

for (const p of paths) await compare(p)
for (const p of refusals) await compare(p)
// Somebody's own key must not be what is asked with: the answer is the same.
await compare('/3/movie/438631?api_key=wrong&language=en-US')
await compare('/3/movie/438631?language=en-US', { method: 'POST' })

const trending = (await ask(reference, '/3/trending/all/week?language=en-US')).body as { results: { poster_path: string }[] }
for (const { poster_path } of trending.results.slice(0, 12)) {
  await compare(`/img/w342${poster_path}`)
}

// What the Worker keeps, it must also give back.
const again = await Promise.all(paths.slice(0, 8).map((p) => ask(worker, p)))
const hits = again.filter((a) => a.edge === 'HIT').length
console.log(`${hits} of ${again.length} answered from the cache the second time`)
if (hits === 0) failed += 1
process.exit(failed ? 1 : 0)
