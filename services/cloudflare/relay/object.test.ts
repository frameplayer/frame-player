/**
 * The room's key in KV, whose life is longer than any scenario: an object on a
 * made-up platform, put to sleep and woken by making another on the same storage.
 */

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({
  resolve: (name, context, next) =>
    name === 'cloudflare:workers'
      ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }', shortCircuit: true }
      : next(name, context),
})
const { RoomObject } = await import('./object.ts')

const DAY = 24 * 60 * 60_000

function platform() {
  const stored = new Map<string, unknown>()
  const keys = new Map<string, string>()
  const said: any[] = []
  const it = { puts: 0, fails: false, said }
  let attachment: any = { conn: 'c1', code: 'ABC234', create: true, joined: false, seen: Date.now(), key: '' }
  const ws = {
    deserializeAttachment: () => attachment,
    serializeAttachment: (a: unknown) => (attachment = a),
    send: (text: string) => said.push(JSON.parse(text)),
    close() {},
  }
  const ctx = {
    getWebSockets: () => [ws],
    blockConcurrencyWhile: (f: () => Promise<void>) => f(),
    waitUntil() {},
    storage: {
      kv: { get: (k: string) => stored.get(k), put: (k: string, v: unknown) => stored.set(k, structuredClone(v)) },
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAll: async () => stored.clear(),
    },
  }
  const KEYS = {
    get: async (k: string) => keys.get(k) ?? null,
    put: async (k: string, v: string) => {
      it.puts += 1
      if (it.fails) throw new Error('KV is away')
      keys.set(k, v)
    },
    delete: async (k: string) => keys.delete(k),
  }
  const wake = () => new RoomObject(ctx as never, { KEYS } as never)
  const settled = () => new Promise((r) => setImmediate(r))
  return { it, ws: ws as never, wake, settled }
}

const HELLO = JSON.stringify({ t: 'hello', ver: 1, room: '', name: 'a', app: 'fp1/t', caps: [] })
const PING = JSON.stringify({ t: 'ping', c: 1 })

test('a key is renewed once a day, however often the object wakes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
  const { it, ws, wake, settled } = platform()
  await wake().webSocketMessage(ws, HELLO)
  assert.equal(it.said[0].t, 'welcome')
  assert.equal(it.puts, 1)
  for (const puts of [2, 3]) {
    t.mock.timers.tick(DAY)
    for (let i = 0; i < 3; i++) {
      const object = wake()
      await settled()
      await object.webSocketMessage(ws, PING)
      assert.equal(it.puts, puts, `wake ${i}`)
    }
  }
})

test('a key that could not be written is written at the next message', async () => {
  const { it, ws, wake, settled } = platform()
  it.fails = true
  await wake().webSocketMessage(ws, HELLO)
  await settled()
  it.fails = false
  const object = wake()
  await settled()
  await object.webSocketMessage(ws, PING)
  assert.equal(it.puts, 2)
  await object.webSocketMessage(ws, PING)
  assert.equal(it.puts, 2)
})
