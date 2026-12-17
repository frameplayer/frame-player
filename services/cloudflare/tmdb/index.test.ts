import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import worker, { TTL_IMAGE, ttlFor, type TmdbEnv } from './index.ts'

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

/** Runs the worker against a TMDB that answers `answer`, and says what TMDB was asked. */
async function ask(path: string, { answer = new Response('{}'), env = {}, init = {} }: {
  answer?: Response
  env?: Partial<TmdbEnv>
  init?: RequestInit
} = {}) {
  const asked: URL[] = []
  globalThis.fetch = async (input) => {
    asked.push(new URL(String(input)))
    return answer
  }
  const counted: string[] = []
  const limit = async ({ key }: { key: string }) => {
    counted.push(key)
    return { success: true }
  }
  const request = new Request(`https://proxy.example${path}`, init)
  const response = await worker.fetch(request as never, { FP_TMDB_KEY: 'ours', MISSES: { limit }, ...env })
  return { response, asked, counted }
}

test('nothing is kept longer than the six months the TMDB terms allow', () => {
  const sixMonths = 180 * 24 * 60 * 60
  for (const path of ['/3/trending/all/week', '/3/search/multi', '/3/movie/1', '/3/tv/1/season/1', '/3/configuration']) {
    assert.ok(ttlFor(path) > 0 && ttlFor(path) < sixMonths, path)
  }
  assert.ok(TTL_IMAGE < sixMonths)
})

test('the key is ours whatever the client sends, and never in the answer', async () => {
  const { response, asked } = await ask('/3/search/multi?query=x&api_key=theirs')
  assert.deepEqual(asked[0].searchParams.getAll('api_key'), ['ours'])
  assert.equal(response.headers.get('cache-control'), 'public, max-age=1800')
  assert.ok(![...response.headers.values()].join().includes('ours'))
})

test('a failure is passed on and not kept', async () => {
  for (const status of [401, 404, 429]) {
    const { response } = await ask('/3/movie/1', { answer: new Response('{}', { status }) })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('cloudflare-cdn-cache-control'), null)
  }
})

test('what is refused never reaches TMDB', async () => {
  for (const [path, status, env, init] of [
    ['/3/movie/1', 403, { TMDB_TOKEN: 'secret' }, {}],
    ['/3/movie/1', 405, {}, { method: 'POST' }],
    ['/img/w500/..%2f..%2fx', 400, {}, {}],
    ['/img/w500/a/b.jpg', 400, {}, {}],
    ['/4/anything', 404, {}, {}],
  ] as const) {
    const { response, asked } = await ask(path, { env, init })
    assert.equal(response.status, status, path)
    assert.equal(asked.length, 0, path)
  }
})

test('with a token set, each token has stored answers of its own', async () => {
  const init = { headers: { 'x-fp-token': 'secret' } }
  const { response } = await ask('/3/movie/1', { env: { TMDB_TOKEN: 'secret' }, init })
  assert.equal(response.headers.get('vary'), 'X-FP-Token')
})

test('a viewer is named by the mirror only when it has the key', async () => {
  const from = (key: string) => ({
    env: { TMDB_MIRROR_KEY: 'mirror' },
    init: { headers: { 'cf-connecting-ip': '192.0.2.1', 'x-frame-player-mirror-key': key, 'x-frame-player-visitor-ip': '2001:db8::7' } },
  })
  assert.deepEqual((await ask('/3/movie/1', from('mirror'))).counted, ['2001:db8::7'])
  assert.deepEqual((await ask('/3/movie/1', from('wrong'))).counted, ['192.0.2.1'])
  assert.deepEqual((await ask('/3/movie/1', { ...from(''), env: {} })).counted, ['192.0.2.1'])
})
