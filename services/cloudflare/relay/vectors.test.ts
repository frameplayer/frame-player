/**
 * The same evenings as the Go relay, with the same words: see
 * `services/relay/vectors_test.go`, which records them. `bun run test:vectors`
 * makes the recording first; a plain `bun run test` skips this file.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseClient, Refusal, type ClientMsg, type ServerMsg } from './protocol.ts'
import { newRoom, Room } from './room.ts'

interface Step {
  op: 'join' | 'leave' | 'drop' | 'timeline' | 'ready' | 'wait' | 'host' | 'mode' | 'signal' | 'tick'
  conn: number
  at: number
  caps?: string[]
  resume?: string
  msg?: Partial<ClientMsg>
  err?: string
  out: { conn: number; msg: unknown }[]
  kill?: number[]
}

interface Page {
  lang: 'ru' | 'en'
  version: string
  gone: boolean
  body: string
}

const path = process.env.RELAY_VECTORS
const skip = path ? false : 'RELAY_VECTORS is not set'
const recorded = path
  ? (JSON.parse(readFileSync(path, 'utf8')) as { rooms: Step[][]; frames: { raw: string; err?: string; msg?: object }[]; pages: Page[] })
  : { rooms: [], frames: [], pages: [] }

test('a room says what the Go room says', { skip }, () => {
  let steps = 0
  for (const [n, evening] of recorded.rooms.entries()) {
    let room = new Room(newRoom('ABC123', 1_000_000))
    for (const [i, step] of evening.entries()) {
      const where = `evening ${n}, step ${i} (${step.op})`
      const due = room.nextTick(evening[i - 1]?.at ?? 1_000_000)
      const got = play(room, step)
      assert.deepEqual(got.out, byConn(step.out), where)
      assert.equal(got.err, step.err, where)
      assert.deepEqual(got.kill, step.kill ?? [], where)
      // The alarm's promise: a sweep before `nextTick` has nothing to say.
      if (step.op === 'tick' && step.at < due) assert.deepEqual(step.out, [], `${where}: nothing was due`)
      // Evicted and read back after every step, as an object may be.
      room = new Room({ ...JSON.parse(JSON.stringify(room.s)), latest: 0 })
      steps += 1
    }
  }
  assert.ok(steps > 10_000)
})

function play(room: Room, step: Step) {
  const conn = String(step.conn)
  const m = { ready: null, reason: '', link: '', progress: 0, id: '', to: '', data: '', hostOnly: null, shareAudio: null, shareSubs: null, ...step.msg }
  const said: { conn: number; msg: unknown }[] = []
  let err: string | undefined
  try {
    switch (step.op) {
      case 'join': {
        const token = step.resume ? (room.s.members[step.resume]?.token ?? 'spent') : ''
        const w = room.join(
          { conn, id: `m${step.conn}`, name: step.msg?.name ?? '', app: step.msg?.app ?? '', caps: step.caps ?? [], resume: token },
          step.at,
        )
        said.push({ conn: step.conn, msg: { ...w, resume: `token of ${w.me}` } })
        break
      }
      case 'leave':
        room.leave(conn, step.at)
        break
      case 'drop':
        room.drop(conn, step.at)
        break
      case 'timeline': {
        const t = step.msg!.timeline!
        room.setTimeline(conn, { ...t, content: t.content ?? null, tracks: t.tracks ?? null }, step.at)
        break
      }
      case 'ready':
        room.setReady(conn, m, step.at)
        break
      case 'wait':
        room.keepWaiting(conn, m.id, step.at)
        break
      case 'host':
        room.transferHost(conn, m.to, step.at)
        break
      case 'signal':
        room.signal(conn, m.to, m.data)
        break
      case 'mode':
        room.setMode(conn, m, step.at)
        break
      case 'tick':
        room.tick(step.at)
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e
    err = e.message
  }
  const kill: number[] = []
  for (const o of room.outbox) {
    if ('kill' in o) kill.push(Number(o.conn))
    else said.push({ conn: Number(o.conn), msg: JSON.parse(JSON.stringify(o.msg)) as ServerMsg })
  }
  room.outbox = []
  return { out: byConn(said), err, kill }
}

/**
 * What each connection heard, in its own order. Between two connections there
 * is none to compare. The Go room also writes to the sockets of members who
 * are away, as this one does: `object.ts` is where those go nowhere.
 */
function byConn(out: { conn: number; msg: unknown }[]) {
  const heard: Record<number, unknown[]> = {}
  for (const { conn, msg } of out) (heard[conn] ??= []).push(rounded(msg))
  return heard
}

/** Go fuses a multiplication and an addition where the processor can, which moves the last digit of a position. */
function rounded(msg: unknown): unknown {
  return JSON.parse(JSON.stringify(msg), (k, v) => (k === 'position' ? Math.round(v * 1e6) / 1e6 : v))
}

const SWITCHES = ['ready', 'hostOnly', 'shareAudio', 'shareSubs']

test('a frame is refused, or read, as Go does it', { skip }, () => {
  assert.ok(recorded.frames.length > 70)
  for (const { raw, err, msg } of recorded.frames) {
    const where = raw.slice(0, 120)
    let got: ClientMsg | undefined
    let refused: string | undefined
    try {
      got = parseClient(raw)
    } catch (e) {
      assert.ok(e instanceof Refusal, where)
      refused = e.message
    }
    assert.equal(refused, err, where)
    if (!got) continue
    // Go leaves out what is empty; the comparison is of what is there.
    for (const [k, v] of Object.entries(msg!)) assert.deepEqual(got[k as keyof ClientMsg], v, `${where}: ${k}`)
    for (const [k, v] of Object.entries(got)) {
      if (k in msg!) continue
      // "Not said" and "no" are two answers for a switch: one leaves it alone.
      if (SWITCHES.includes(k)) assert.equal(v, null, `${where}: ${k} was not said`)
      else assert.ok(!v || (Array.isArray(v) && v.length === 0), `${where}: ${k} is not empty`)
    }
  }
})

test('the invitation is the same page', { skip }, async () => {
  // What wrangler's `rules` do for the bundle: a file as its text.
  registerHooks({
    load(url, context, next) {
      if (/\.(html|svg)$/.test(url)) {
        return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(fileURLToPath(url), 'utf8'))}` }
      }
      return next(url, { ...context, importAttributes: url.endsWith('.json') ? { type: 'json' } : context.importAttributes })
    },
  })
  const { joinPage } = await import('./page.ts')
  // The engines leave different blank space where the comments were.
  const plain = (html: string) =>
    html
      .replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '')
      .replace(/&#43;/g, '+')
      .replace(/\s+/g, ' ')
      .replace(/ ?([;{}<>]) ?/g, '$1')
      .split(/(?<=[>;])/)
  assert.equal(recorded.pages.length, 8)
  for (const { lang, version, gone, body } of recorded.pages) {
    assert.deepEqual(plain(joinPage('ABC123', lang, version || null, gone)), plain(body), `${lang} ${version} ${gone}`)
  }
})
