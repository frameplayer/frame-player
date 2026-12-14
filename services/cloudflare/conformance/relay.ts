/**
 * The same evening in two relays, over the wire, with what each said compared.
 *
 *   node conformance/relay.ts ws://127.0.0.1:8080 wss://relay.example [--slow] [--only name]
 *
 * The first is the reference (the Go relay), the second a Worker, which is
 * asked twice: with the room named in the address and, as a player from before
 * that does, without. `vectors.test.ts` is where the rules are compared, with a
 * clock it can move; this is for everything around them: sockets, closes, the
 * handshake, storage, alarms, the pages. `--slow` adds the waits of 45 s, two
 * minutes and five.
 *
 * Every scenario is a viewer of its own address, or the join limit would stop
 * the run: both relays are given the same `RELAY_MIRROR_KEY`, and this is sent
 * it (`CONFORMANCE_MIRROR_KEY`) with a made-up address beside it.
 */

import assert from 'node:assert/strict'

type Msg = Record<string, any>

const args: string[] = process.argv.slice(2)
const slow = args.includes('--slow')
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : ''
const [reference, worker] = args.filter((a) => /^wss?:/.test(a)).map((a) => a.replace(/\/$/, ''))
const mirrorKey = process.env.CONFORMANCE_MIRROR_KEY ?? ''
if (!reference || !worker || !mirrorKey) {
  console.error('usage: CONFORMANCE_MIRROR_KEY=… node conformance/relay.ts <reference> <worker> [--slow] [--only name]')
  process.exit(2)
}

// The key is worth something to whoever sees it on the way.
for (const url of [reference, worker]) {
  if (url.startsWith('wss://') || /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(url)) continue
  console.error(`${url}: a relay that is not on this machine has to be wss://`)
  process.exit(2)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const v6 = () => `2001:db8:${[...crypto.getRandomValues(new Uint16Array(6))].map((n) => n.toString(16)).join(':')}`

const CAPS = ['resume', 'torrent']
const FILM = { kind: 'url', url: 'https://example.org/a', title: 'A <b> & "c"', duration: 100 }
const OTHER = { kind: 'url', url: 'https://example.org/b', title: 'Другой', duration: 100 }
const film = (over: Msg = {}) => ({ content: FILM, tracks: null, paused: false, position: 10, speed: 1, at: 0, rev: 0, by: '', ...over })

// ---- a connection -----------------------------------------------------------

class Peer {
  log: Msg[] = []
  closed: { code: number } | null = null
  welcome: Msg | null = null
  private ws: WebSocket
  private waiters: (() => void)[] = []
  readonly opened: Promise<void>

  constructor(url: string, ip: string) {
    this.ws = new WebSocket(url, {
      headers: { 'x-frame-player-mirror-key': mirrorKey, 'x-frame-player-visitor-ip': ip },
    } as never)
    this.ws.binaryType = 'arraybuffer'
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve()
      this.ws.onerror = (e) => reject(new Error(`could not open ${url}: ${(e as ErrorEvent).message}`))
    })
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Msg
      if (m.t === 'welcome') this.welcome = m
      this.log.push(m)
      this.wake()
    }
    this.ws.onclose = (e) => {
      this.closed = { code: e.code }
      this.wake()
    }
  }
  private wake() {
    const w = this.waiters
    this.waiters = []
    for (const f of w) f()
  }
  raw(text: string | Uint8Array) {
    this.ws.send(text as string)
  }
  send(m: Msg) {
    this.raw(JSON.stringify(m))
  }
  ready(ready = true, more: Msg = {}) {
    this.send({ t: 'ready', ready, ...more })
  }
  play(over: Msg = {}) {
    this.send({ t: 'timeline', timeline: film(over) })
  }
  close() {
    this.ws.close()
  }
  async until(what: (m: Msg) => boolean, ms = 8000): Promise<Msg> {
    const end = Date.now() + ms
    let from = 0
    for (;;) {
      for (; from < this.log.length; from++) if (what(this.log[from])) return this.log[from]
      const left = end - Date.now()
      if (left <= 0) throw new Error(`waited ${ms} ms in vain; heard ${JSON.stringify(this.log.slice(-3))}`)
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), sleep(left)])
    }
  }
  async untilClosed(ms = 15_000) {
    const end = Date.now() + ms
    while (!this.closed) {
      if (Date.now() > end) throw new Error('never closed')
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), sleep(100)])
    }
  }
}

/** One scenario against one relay. */
class Evening {
  peers: Peer[] = []
  notes: unknown[] = []
  readonly ip = v6()
  private base: string
  private named: boolean
  constructor(base: string, named: boolean) {
    this.base = base
    this.named = named
  }
  /** A socket that has said nothing; `room` is what its `hello` is going to say. */
  async open(room = '', ip = this.ip): Promise<Peer> {
    const p = new Peer(`${this.base}/ws${this.named ? `?room=${encodeURIComponent(room || 'new')}` : ''}`, ip)
    this.peers.push(p)
    await p.opened
    return p
  }
  async hello(room = '', more: Msg = {}, ip = this.ip): Promise<Peer> {
    const p = await this.open(room, ip)
    p.send({ t: 'hello', ver: 1, room, name: `peer ${this.peers.length}`, app: 'fp1/test', caps: CAPS, ...more })
    return p
  }
  async join(room = '', more: Msg = {}, ip = this.ip): Promise<Peer> {
    const p = await this.hello(room, more, ip)
    await p.until((m) => m.t === 'welcome')
    await p.until((m) => m.t === 'members')
    return p
  }
  /** Two people, both ready, a film playing. */
  async pair(): Promise<[Peer, Peer, string]> {
    const a = await this.join()
    const code = a.welcome!.room as string
    const b = await this.join(code)
    a.ready()
    await b.until((m) => m.t === 'members' && m.members[0].ready)
    b.ready()
    await a.until((m) => m.t === 'members' && m.members.length === 2 && m.waiting.length === 0)
    a.play()
    for (const p of [a, b]) await p.until((m) => m.t === 'timeline' && m.content !== null && !m.paused)
    return [a, b, code]
  }
  async page(path: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
    const url = this.base.replace(/^ws/, 'http') + path
    const r = await fetch(url, {
      redirect: 'manual',
      ...init,
      headers: { 'x-frame-player-mirror-key': mirrorKey, 'x-frame-player-visitor-ip': this.ip, ...headers },
    })
    const head = Object.fromEntries(
      ['content-type', 'cache-control', 'referrer-policy'].map((h) => [h, r.headers.get(h)]),
    )
    // The page's comments reach nobody's screen, and Go's template engine and
    // ours leave different blank space where they were.
    const body = (await r.text())
      .replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '')
      .replace(/&#43;/g, '+')
      .replace(/\s+/g, ' ')
      .replace(/ ?([;{}<>]) ?/g, '$1')
      // In pieces, so that a difference is shown as one.
      .split(/(?<=[>;])/)
    return { status: r.status, head, body }
  }
}

// ---- what may differ --------------------------------------------------------

/** Names for what each relay draws at random, and nothing of when it happened. */
function transcript(e: Evening) {
  const names = new Map<string, string>()
  const name = (v: unknown, as: string) => typeof v === 'string' && v && !names.has(v) && names.set(v, as)
  e.peers.forEach((p, i) => {
    name(p.welcome?.me, `member${i}`)
    name(p.welcome?.resume, `token${i}`)
    name(p.welcome?.room, `CODE${i}`)
  })
  const clean = (v: unknown, key = ''): unknown => {
    if (typeof v === 'string') {
      let s = v
      for (const [from, to] of names) s = s.replaceAll(from, to)
      return s
    }
    if (typeof v === 'number') {
      if (key === 'at' || key === 'now' || key === 's') return v > 1.7e12 ? 'a time' : `not a time: ${v}`
      if (key === 'position') return Math.round(v / 2) * 2
      return v
    }
    if (Array.isArray(v)) return v.map((x) => clean(x))
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, clean((v as Msg)[k], k)]),
      )
    }
    return v
  }
  return {
    peers: e.peers.map((p) => ({
      heard: p.log.map((m) => clean(m)),
      // A socket the relay simply dropped ends as the transport has it; a
      // refusal's code is part of the answer.
      closed: p.closed && (p.closed.code === 1008 || p.closed.code === 1009 ? p.closed.code : 'closed'),
    })),
    notes: clean(e.notes),
  }
}

// ---- the evenings -----------------------------------------------------------

const scenarios: Record<string, (e: Evening) => Promise<void>> = {
  async 'two people share a timeline'(e) {
    const [a, b] = await e.pair()
    b.play({ position: 50, paused: true })
    await a.until((m) => m.t === 'timeline' && m.paused && m.position === 50)
    a.play({ position: 20, speed: 1.5, tracks: { audio: { lang: 'ru' } } })
    await b.until((m) => m.t === 'timeline' && m.speed === 1.5)
  },
  async 'a ping is answered with the reading it carried'(e) {
    const a = await e.join()
    a.send({ t: 'ping', c: 123456 })
    await a.until((m) => m.t === 'pong')
  },
  async 'a room that is not there'(e) {
    const p = await e.hello('ZZZZZZ')
    await p.untilClosed()
  },
  async 'a client from the future'(e) {
    const p = await e.hello('', { ver: 2 })
    await p.untilClosed()
  },
  async 'a first message that is not a hello'(e) {
    for (const text of ['{"t":"ping","c":1}', 'nonsense', '{"t":"hello","ver":1,"name":5}']) {
      const p = await e.open()
      p.raw(text)
      await p.untilClosed()
    }
  },
  async 'nothing said at all'(e) {
    const p = await e.open()
    await p.untilClosed(20_000)
  },
  async 'a code as a person types it'(e) {
    const a = await e.join()
    const code = a.welcome!.room as string
    await e.join(` ${code.slice(0, 3).toLowerCase()}-${code.slice(3)} `)
  },
  async 'frames that are binary'(e) {
    const a = await e.join()
    const b = await e.open(a.welcome!.room as string)
    const binary = (m: Msg) => b.raw(new TextEncoder().encode(JSON.stringify(m)))
    binary({ t: 'hello', ver: 1, room: a.welcome!.room, name: 'b', app: 'fp1/t', caps: CAPS })
    binary({ t: 'ping', c: 7 })
    await b.until((m) => m.t === 'pong' && m.c === 7)
  },
  async 'bad messages are answered and survived'(e) {
    const a = await e.join()
    for (const text of ['{', '[]', '{"t":"nope"}', '{"t":"ready"}', '{"t":"hello","ver":1}', '{"t":"mode"}', '{"t":"wait"}']) a.raw(text)
    a.send({ t: 'timeline', timeline: film({ speed: 9 }) })
    a.send({ t: 'timeline', timeline: film({ content: 'x'.repeat(5000) }) })
    a.raw(new TextEncoder().encode('{"t":"ping","c":7}'))
    await a.until((m) => m.t === 'pong')
  },
  async 'a frame too large ends the connection'(e) {
    const [a, b] = await e.pair()
    b.raw(JSON.stringify({ t: 'ping', c: 1, pad: 'x'.repeat(9000) }))
    await b.untilClosed()
    await a.until((m) => m.t === 'members' && m.members.some((x: Msg) => x.away))
  },
  async 'too many messages end the connection'(e) {
    const [a, b] = await e.pair()
    for (let i = 0; i < 120; i++) b.send({ t: 'ping', c: 5 })
    await b.untilClosed()
    await a.until((m) => m.t === 'members' && m.members.some((x: Msg) => x.away))
    // How many were answered first is a matter of milliseconds, and the Go
    // relay's last word races its own close.
    b.log = b.log.filter((m) => m.t !== 'pong' && m.t !== 'error')
  },
  async 'a host-only room'(e) {
    const [a, b] = await e.pair()
    b.send({ t: 'mode', hostOnly: true })
    await b.until((m) => m.t === 'error')
    a.send({ t: 'mode', hostOnly: true, shareSubs: true })
    await b.until((m) => m.t === 'members' && m.hostOnly)
    b.play({ position: 90 })
    await b.until((m) => m.t === 'error' && b.log.filter((x) => x.t === 'error').length === 2)
  },
  async 'readiness freezes the room and thaws it'(e) {
    const [a, b] = await e.pair()
    b.ready(false, { reason: 'loading', progress: 5, link: 'poor' })
    await a.until((m) => m.t === 'timeline' && m.paused)
    b.ready(false, { reason: 'no-peers', progress: 6, link: 'poor' })
    await a.until((m) => m.t === 'members' && m.members[1]?.reason === 'no-peers')
    b.ready(true, { link: 'good' })
    await a.until((m) => m.t === 'timeline' && !m.paused && m.by === '')
  },
  async 'the host hands the role over'(e) {
    const [a, b] = await e.pair()
    b.send({ t: 'host', to: b.welcome!.me })
    await b.until((m) => m.t === 'error')
    a.send({ t: 'host', to: b.welcome!.me })
    await a.until((m) => m.t === 'members' && m.host === b.welcome!.me)
    b.send({ t: 'bye' })
    await b.untilClosed()
    await a.until((m) => m.t === 'members' && m.members.length === 1)
  },
  async 'a goodbye is leaving'(e) {
    const [a, b, code] = await e.pair()
    a.send({ t: 'bye' })
    await a.untilClosed()
    await b.until((m) => m.t === 'members' && m.members.length === 1)
    const c = await e.join(code, { resume: a.welcome!.resume })
    assert.notEqual(c.welcome!.me, a.welcome!.me)
  },
  async 'a lost connection comes back as the same member'(e) {
    const [a, b, code] = await e.pair()
    a.close()
    await b.until((m) => m.t === 'members' && m.members.some((x: Msg) => x.away))
    const back = await e.join(code, { resume: a.welcome!.resume, recreate: true })
    assert.equal(back.welcome!.me, a.welcome!.me)
    back.play({ position: 70 })
    await b.until((m) => m.t === 'timeline' && m.position === 70)
  },
  async 'a second connection of one member replaces the first'(e) {
    const [a, b, code] = await e.pair()
    const again = await e.join(code, { resume: a.welcome!.resume })
    await a.untilClosed()
    again.ready()
    again.play({ position: 60 })
    await b.until((m) => m.t === 'timeline' && m.position === 60)
  },
  async 'a player that cannot come back is gone at once'(e) {
    const a = await e.join()
    const b = await e.join(a.welcome!.room, { caps: ['torrent'] })
    b.close()
    await a.until((m) => m.t === 'members' && m.members.length === 1 && a.log.filter((x) => x.t === 'members').length === 3)
  },
  async 'the last one out stops the film, and the room waits'(e) {
    const [a, b, code] = await e.pair()
    a.send({ t: 'bye' })
    await a.untilClosed()
    await sleep(300)
    b.send({ t: 'bye' })
    await b.untilClosed()
    await sleep(300)
    const c = await e.join(code)
    assert.equal(c.welcome!.timeline.paused, true)
    assert.deepEqual(c.welcome!.timeline.content, FILM)
  },
  async 'a room nobody has is made again under its code'(e) {
    // Drawn here, so that neither relay can hold it.
    const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[b & 31]).join('')
    const a = await e.join(code, { recreate: true, resume: 'A'.repeat(26) })
    assert.equal(a.welcome!.room, code)
    await e.join(code)
  },
  async 'a full room'(e) {
    const a = await e.join()
    for (let i = 1; i < 16; i++) await e.join(a.welcome!.room, {}, v6())
    const p = await e.hello(a.welcome!.room, {}, v6())
    await p.untilClosed()
    await a.until((m) => m.t === 'members' && m.members.length === 16)
  },
  async 'joining without end is refused'(e) {
    // The eleventh by Go's count; Cloudflare's is approximate, and refuses a
    // few later. What has to be equal is that it ends, and how.
    let allowed = 0
    for (; allowed < 40; allowed++) {
      const p = await e.hello('ZZZZZZ')
      await p.untilClosed()
      if (p.log[0].code === 'rate_limited') break
    }
    assert.ok(allowed >= 10 && allowed < 30, `${allowed} joins were allowed`)
    e.peers = e.peers.slice(-1)
  },
  async 'the pages'(e) {
    const a = await e.join()
    const code = a.welcome!.room as string
    const ru = { 'accept-language': 'ru-RU,ru;q=0.9' }
    for (const [path, headers] of [
      [`/j/${code}`, {}],
      [`/j/${code}?v=2`, ru],
      [`/j/${code.toLowerCase()}`, { 'accept-language': 'de, en;q=0.5' }],
      ['/j/ZZZZZZ', ru],
      ['/j/ZZZZZZ', {}],
      ['/j/nope', {}],
      ['/j/', {}],
      ['/healthz', {}],
      ['/favicon.svg', {}],
      ['/elsewhere', {}],
    ] as [string, Record<string, string>][]) {
      e.notes.push({ path: path.toUpperCase(), ...(await e.page(path, headers)) })
    }
    e.notes.push({ status: (await e.page('/healthz', {}, { method: 'POST' })).status })
  },

  // ---- the long ones --------------------------------------------------------

  async 'slow: a member who never reports is let go after 45 s'(e) {
    const a = await e.join()
    a.ready()
    a.play()
    await a.until((m) => m.t === 'timeline' && !m.paused)
    const b = await e.join(a.welcome!.room)
    const started = Date.now()
    const beat = setInterval(() => [a, b].forEach((p) => p.send({ t: 'ping', c: 1 })), 10_000)
    await a.until((m) => m.t === 'members' && m.members[1]?.late, 60_000)
    clearInterval(beat)
    const took = (Date.now() - started) / 1000
    assert.ok(took > 44 && took < 48, `let go after ${took} s`)
    await b.until((m) => m.t === 'timeline' && !m.paused)
    for (const p of e.peers) p.log = p.log.filter((m) => m.t !== 'pong')
  },
  async 'slow: a seat is held for two minutes'(e) {
    const [a, b, code] = await e.pair()
    const beat = setInterval(() => b.send({ t: 'ping', c: 1 }), 10_000)
    a.close()
    const started = Date.now()
    await b.until((m) => m.t === 'members' && m.members.length === 2 && m.members[0].away)
    const count = b.log.length
    await b.until((m) => b.log.indexOf(m) >= count && m.t === 'members' && m.members.length === 1, 140_000)
    clearInterval(beat)
    const took = (Date.now() - started) / 1000
    assert.ok(took > 119 && took < 124, `gone after ${took} s`)
    const late = await e.join(code, { resume: a.welcome!.resume })
    assert.notEqual(late.welcome!.me, a.welcome!.me)
    b.log = b.log.filter((m) => m.t !== 'pong')
  },
  async 'slow: a quiet room is still itself after a minute'(e) {
    // Long enough for the object to hibernate and lose its memory.
    const [a, b] = await e.pair()
    await sleep(60_000)
    b.play({ position: 33, paused: true })
    await a.until((m) => m.t === 'timeline' && m.position === 33, 20_000)
    a.send({ t: 'mode', hostOnly: true })
    await b.until((m) => m.t === 'members' && m.hostOnly)
  },
  async 'slow: everybody dropped, and one is back within two minutes'(e) {
    const [a, b, code] = await e.pair()
    a.close()
    await sleep(1000)
    b.close()
    await sleep(100_000)
    const back = await e.join(code, { resume: b.welcome!.resume, recreate: true })
    assert.equal(back.welcome!.me, b.welcome!.me)
    assert.deepEqual(back.welcome!.timeline.content, FILM)
  },
  async 'slow: an empty room is kept for five minutes, and no longer'(e) {
    const [a, b, code] = await e.pair()
    a.send({ t: 'bye' })
    await a.untilClosed()
    await sleep(300)
    b.send({ t: 'bye' })
    await sleep(270_000)
    const c = await e.join(code)
    assert.deepEqual(c.welcome!.timeline.content, FILM)
    c.send({ t: 'bye' })
    await sleep(310_000)
    await (await e.hello(code)).untilClosed()
    e.notes.push((await e.page(`/j/${code}`)).body)
  },
  async 'slow: a film changed after a wait ran out'(e) {
    const [a, b] = await e.pair()
    const beat = setInterval(() => [a, b].forEach((p) => p.send({ t: 'ping', c: 1 })), 10_000)
    b.ready(false, { reason: 'loading' })
    await a.until((m) => m.t === 'members' && m.members[1]?.late, 60_000)
    a.play({ content: OTHER })
    const frozen = await b.until((m) => m.t === 'timeline' && m.content?.url === OTHER.url && m.paused)
    const members = (n: number) =>
      b.until(() => b.log.slice(b.log.indexOf(frozen)).filter((m) => m.t === 'members').length >= n)
    await members(1)
    a.send({ t: 'wait', id: b.welcome!.me })
    await members(2)
    b.ready()
    await a.until((m) => m.t === 'timeline' && m.content?.url === OTHER.url && !m.paused && m.by === '')
    clearInterval(beat)
    for (const p of e.peers) p.log = p.log.filter((m) => m.t !== 'pong')
  },
}

// ---- the comparison ---------------------------------------------------------

const roads = [
  { road: 'reference', base: reference, named: false },
  { road: 'worker, room in the address', base: worker, named: true },
  { road: 'worker, room in the hello', base: worker, named: false },
]

async function run(name: string): Promise<boolean> {
  const results = await Promise.all(
    roads.map(async ({ road, base, named }) => {
      const e = new Evening(base, named)
      let failure = ''
      try {
        await scenarios[name](e)
        await sleep(700)
      } catch (err) {
        failure = `${road}: ${(err as Error).message}`
      }
      const said = transcript(e)
      for (const p of e.peers) p.close()
      return { road, said, failure }
    }),
  )
  const problems = results.map((r) => r.failure).filter(Boolean)
  for (const r of problems.length ? [] : results.slice(1)) {
    try {
      assert.deepEqual(r.said, results[0].said)
    } catch (err) {
      problems.push(`${r.road} differs (+ it, - the reference):\n${(err as Error).message.slice(0, 3000)}`)
    }
  }
  console.log(`${problems.length ? '✖' : '✔'} ${name}`)
  for (const p of problems) console.log(`    ${p.replaceAll('\n', '\n    ')}`)
  return problems.length === 0
}

const names = Object.keys(scenarios).filter((n) => n.includes(only) && (slow || !n.startsWith('slow:')))
if (!names.length) {
  console.error(`no scenario has "${only}" in its name${slow ? '' : ' (the long ones need --slow)'}`)
  process.exit(2)
}
let ok = true
for (const n of names.filter((n) => !n.startsWith('slow:'))) ok = (await run(n)) && ok
// The long ones are mostly waiting, so they wait together.
if (slow) ok = (await Promise.all(names.filter((n) => n.startsWith('slow:')).map(run))).every(Boolean) && ok
process.exit(ok ? 0 : 1)
