/**
 * One room, as a Durable Object named by its code: its sockets, its clock and
 * what it keeps. The rules of a room are `room.ts`; this is everything the Go
 * relay does around them in `conn.go` and `hub.go`.
 *
 * **An object is billed while it runs and while it is idle but unable to
 * hibernate**, so nothing here may keep it awake: the sockets are hibernatable,
 * there is no interval, and the one timer is cleared by the `hello` it waits
 * for. The room's deadlines are an alarm.
 *
 * **What it stores is sealed, and the key is deleted with the room.** The
 * object can be evicted between two messages, so the room has to be in storage;
 * and a SQLite-backed object's storage can be restored to any moment of the
 * last 30 days, `deleteAll` included, which nothing turns off. A relay that
 * promises to forget a room cannot leave its members' names and films in there.
 * So the stored value is AES-GCM under a key of the room's own. The key lives in
 * the sockets' attachments and, for the times there are none, in a KV entry
 * that goes when the room does; what the history then holds is noise.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { DurableObject } from 'cloudflare:workers'
import { bytes, MAX_FRAME_BYTES, newId, newToken, parseClient, Refusal, type ServerMsg } from './protocol.ts'
import { newRoom, Room, type RoomState } from './room.ts'

const ROOM_TTL = 5 * 60_000
const HANDSHAKE_TIMEOUT = 10_000
const MSG_PER_SECOND = 20
const MSG_BURST = 40

/**
 * How long a connection may say nothing before it is taken for dead.
 *
 * The Go relay sends a protocol ping every ten seconds and waits ten for the
 * pong. An object cannot send one, so this counts the player's own pings, which
 * come every ten seconds too, except from a window that is hidden: a browser
 * engine may hold its timers to one a minute. Hence a minute and a half. It
 * only decides the connections nobody reported closed, and the player's own
 * watchdog is back on a new socket long before.
 */
const SILENT_AFTER = 90_000
/** When the Go relay would have noticed: what a silent member's absence is counted from. */
const NOTICED_AFTER = 20_000

/** A KV entry nobody deleted (an object that never woke again) goes by itself. */
const KEY_TTL_SECONDS = 7 * 24 * 60 * 60
/** How often a room that is still in use puts its entry's end off. */
const KEY_RENEWED_EVERY = 24 * 60 * 60_000

export interface RelayEnv {
  ROOM: DurableObjectNamespace<RoomObject>
  KEYS: KVNamespace
  JOINS: RateLimit
  PROBES: RateLimit
  /** The secret the project's mirror sends beside a viewer's address; unset, no mirror is believed. */
  RELAY_MIRROR_KEY?: string
}

/** What a socket carries through hibernation. */
interface Attachment {
  conn: string
  /** The object's own name; `ctx.id.name` is not there on every path that wakes it. */
  code: string
  /** May make the room rather than only find it: the code was drawn for this socket. */
  create: boolean
  joined: boolean
  seen: number
  key: string
}

interface Sealed {
  keyName: string
  keptAt: number
  data: Uint8Array
}

export class RoomObject extends DurableObject<RelayEnv> {
  private room: Room | null = null
  /** The state as last written, so a message that changed nothing writes nothing. */
  private saved = ''
  private key = ''
  private keyName = ''
  /** When the key was last put in KV; 0 for not yet, or not successfully. */
  private keptAt = 0
  private alarmAt: number | null = null
  private sockets = new Map<WebSocket, Attachment>()
  private timers = new Map<WebSocket, ReturnType<typeof setTimeout>>()
  private buckets = new Map<WebSocket, { tokens: number; last: number }>()

  constructor(ctx: DurableObjectState, env: RelayEnv) {
    super(ctx, env)
    for (const ws of ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null
      if (a) this.sockets.set(ws, a)
    }
    const sealed = ctx.storage.kv.get<Sealed>('room')
    if (!sealed) return
    ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = await ctx.storage.getAlarm()
      this.keyName = sealed.keyName
      this.keptAt = sealed.keptAt
      const held = [...this.sockets.values()].find((a) => a.key)?.key
      this.key = held ?? (await env.KEYS.get(sealed.keyName)) ?? ''
      try {
        this.saved = open(this.key, sealed.data)
        this.room = new Room({ ...(JSON.parse(this.saved) as RoomState), latest: 0 })
      } catch {
        // No key, so no room: what is stored can be read by nobody.
        await this.destroy()
      }
    })
  }

  /** Whether a room answers to this code: the invitation page's question. */
  async exists(): Promise<boolean> {
    this.expire(Date.now())
    return this.room !== null
  }

  /** The upgrade, from `index.ts`, which has read the code and asked the join limit. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const create = url.searchParams.get('create') === '1'
    if (create && (await this.exists())) return new Response('taken', { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    this.attach(server, {
      conn: newId(),
      code: url.searchParams.get('room') ?? '',
      create,
      joined: false,
      seen: Date.now(),
      key: '',
    })
    this.timers.set(
      server,
      // Without a word, as the Go relay does it: a refusal would end the room
      // for a player that is only slow, and a closed socket it tries again.
      setTimeout(() => {
        this.forget(server)
        server.close(1001, '')
      }, HANDSHAKE_TIMEOUT),
    )
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const a = this.sockets.get(ws)
    if (!a) return
    const now = Date.now()
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    if (text.length > MAX_FRAME_BYTES || bytes(text) > MAX_FRAME_BYTES) {
      this.lost(ws, now)
      ws.close(1009, 'message too big')
    } else if (!a.joined) {
      this.handshake(ws, a, text, now)
    } else {
      this.message(ws, a, text, now)
    }
    this.settle(now)
  }

  async webSocketClose(ws: WebSocket) {
    const now = Date.now()
    this.lost(ws, now)
    try {
      ws.close(1000, '')
    } catch {
      // Nobody is on the other end to answer.
    }
    this.settle(now)
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws)
  }

  async alarm() {
    const now = Date.now()
    this.alarmAt = null
    this.room?.tick(now)
    this.settle(now)
  }

  // ---- messages -------------------------------------------------------------

  private handshake(ws: WebSocket, a: Attachment, text: string, now: number) {
    clearTimeout(this.timers.get(ws))
    this.timers.delete(ws)
    try {
      const msg = parseClient(text)
      if (msg.t !== 'hello') throw new Refusal('bad_message')
      this.expire(now)
      // The address and the `hello` are written by the same player, so a pair
      // that disagrees is a broken client, not a person.
      if (msg.room !== (a.create ? '' : a.code)) throw new Refusal('bad_message')
      if (a.create && this.room) throw new Refusal('busy')
      if (!this.room) {
        if (!a.create && !msg.recreate) throw new Refusal('no_room')
        this.create(a.code, now)
      }
      const room = this.room as unknown as Room
      const welcome = room.join({ ...msg, conn: a.conn, id: newId() }, now)
      this.attach(ws, { ...a, joined: true, seen: now, key: this.key })
      this.send(ws, welcome)
    } catch (e) {
      if (!(e instanceof Refusal)) throw e
      this.refuse(ws, e.message)
    }
  }

  private message(ws: WebSocket, a: Attachment, text: string, now: number) {
    const { room } = this
    if (!room) return
    this.attach(ws, { ...a, seen: now })
    if (!this.allow(ws, now)) {
      this.send(ws, { t: 'error', code: 'rate_limited', message: '' })
      this.lost(ws, now)
      ws.close(1000, '')
      return
    }
    // The alarm is the sweep; this is for one that is late.
    if (now >= room.nextTick(now)) room.tick(now)
    try {
      const msg = parseClient(text)
      switch (msg.t) {
        case 'ping':
          this.send(ws, { t: 'pong', c: msg.c, s: now })
          break
        case 'timeline':
          // `parseClient` refuses one without its timeline.
          room.setTimeline(a.conn, msg.timeline!, now)
          break
        case 'ready':
          room.setReady(a.conn, msg, now)
          break
        case 'wait':
          room.keepWaiting(a.conn, msg.id, now)
          break
        case 'host':
          room.transferHost(a.conn, msg.to, now)
          break
        case 'signal':
          room.signal(a.conn, msg.to, msg.data)
          break
        case 'mode':
          room.setMode(a.conn, msg, now)
          break
        case 'bye':
          room.leave(a.conn, now)
          this.forget(ws)
          ws.close(1000, '')
          break
        default:
          throw new Refusal('bad_message')
      }
    } catch (e) {
      if (!(e instanceof Refusal)) throw e
      // What the room says first (a guest's correction) goes out first.
      this.flush()
      this.send(ws, { t: 'error', code: e.message, message: '' })
    }
  }

  private allow(ws: WebSocket, now: number): boolean {
    // In memory only: an eviction takes ten idle seconds, and a bucket is full
    // again after two.
    const b = this.buckets.get(ws) ?? { tokens: MSG_BURST, last: now }
    b.tokens = Math.min(MSG_BURST, b.tokens + ((now - b.last) / 1000) * MSG_PER_SECOND)
    b.last = now
    this.buckets.set(ws, b)
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  // ---- connections ----------------------------------------------------------

  private attach(ws: WebSocket, a: Attachment) {
    this.sockets.set(ws, a)
    ws.serializeAttachment(a)
  }

  /** The socket is over, whatever still arrives on it. */
  private forget(ws: WebSocket) {
    clearTimeout(this.timers.get(ws))
    this.timers.delete(ws)
    this.buckets.delete(ws)
    this.sockets.delete(ws)
    try {
      ws.serializeAttachment(null)
    } catch {
      // Already gone.
    }
  }

  /** A connection that ended without a goodbye. */
  private lost(ws: WebSocket, at: number) {
    const a = this.sockets.get(ws)
    if (a?.joined) this.room?.drop(a.conn, at)
    this.forget(ws)
  }

  private refuse(ws: WebSocket, code: string) {
    this.send(ws, { t: 'error', code, message: '' })
    this.forget(ws)
    ws.close(1008, code)
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      // Closed under us; `webSocketClose` is on its way.
    }
  }

  /** Deliver what the room said, each message encoded once for everybody. */
  private flush() {
    const { room } = this
    if (!room) return
    const byConn = new Map([...this.sockets].map(([ws, a]) => [a.conn, ws]))
    const encoded = new Map<ServerMsg, string>()
    const out = room.outbox
    room.outbox = []
    for (const o of out) {
      const ws = byConn.get(o.conn)
      if (!ws) continue
      if ('kill' in o) {
        this.forget(ws)
        ws.close(1000, '')
        continue
      }
      const text = encoded.get(o.msg) ?? JSON.stringify(o.msg)
      encoded.set(o.msg, text)
      try {
        ws.send(text)
      } catch {
        // Closed under us; `webSocketClose` is on its way.
      }
    }
  }

  // ---- what every event ends with -------------------------------------------

  private settle(now: number) {
    for (const [ws, a] of this.sockets) {
      if (!a.joined || now - a.seen <= SILENT_AFTER) continue
      this.lost(ws, a.seen + NOTICED_AFTER)
      try {
        ws.close(1001, '')
      } catch {
        // Already gone.
      }
    }
    this.flush()
    this.expire(now)
    this.keepKey(now)
    this.save()
    this.schedule()
  }

  private create(code: string, now: number) {
    this.room = new Room(newRoom(code, now))
    this.key = randomBytes(32).toString('base64')
    this.keyName = newToken()
    this.keptAt = 0
  }

  /**
   * The copy of the key that outlives the sockets. One that failed is tried
   * again at the next message. Never for an empty room: a write overtaken by
   * the deletion would keep the key of a room that is gone.
   */
  private keepKey(now: number) {
    const { room, keyName } = this
    if (!room || room.s.emptySince || now - this.keptAt < KEY_RENEWED_EVERY) return
    this.keptAt = now
    // Said at once: a ping changes nothing else, so nothing else would write it,
    // and the next time the object woke it would renew the key again.
    if (this.saved) this.write()
    this.ctx.waitUntil(
      this.env.KEYS.put(keyName, this.key, { expirationTtl: KEY_TTL_SECONDS }).catch(() => {
        if (this.keyName !== keyName) return
        this.keptAt = 0
        this.write()
      }),
    )
  }

  private expire(now: number) {
    const { room } = this
    if (room && room.s.emptySince && now - room.s.emptySince > ROOM_TTL) this.ctx.waitUntil(this.destroy())
  }

  private async destroy() {
    const { keyName } = this
    this.room = null
    this.saved = this.key = this.keyName = ''
    this.alarmAt = null
    await Promise.all([this.env.KEYS.delete(keyName), this.ctx.storage.deleteAll()])
  }

  private save() {
    if (!this.room) return
    const state = JSON.stringify({ ...this.room.s, latest: 0 })
    if (state === this.saved) return
    this.saved = state
    this.write()
  }

  private write() {
    const { keyName, keptAt } = this
    this.ctx.storage.kv.put('room', { keyName, keptAt, data: seal(this.key, this.saved) } satisfies Sealed)
  }

  /**
   * An alarm costs a request and a written row, so it is moved only to an
   * earlier moment; one that fires for nothing sets the next.
   */
  private schedule() {
    const { room } = this
    if (!room) return
    let next = room.nextTick(Date.now())
    if (room.s.emptySince) next = Math.min(next, room.s.emptySince + ROOM_TTL + 1)
    // Any message looks at every connection, so the alarm is for the case where
    // nobody is left to send one.
    const seen = [...this.sockets.values()].filter((a) => a.joined).map((a) => a.seen)
    if (seen.length) next = Math.min(next, Math.max(...seen) + SILENT_AFTER + 1)
    if (next === Infinity || (this.alarmAt !== null && this.alarmAt <= next)) return
    this.alarmAt = next
    this.ctx.waitUntil(this.ctx.storage.setAlarm(next))
  }
}

// ---- sealing ----------------------------------------------------------------

const IV = 12
const TAG = 16

function seal(key: string, text: string): Uint8Array {
  const iv = randomBytes(IV)
  const c = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv)
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()])
  return new Uint8Array(Buffer.concat([iv, c.getAuthTag(), body]))
}

function open(key: string, data: Uint8Array): string {
  const raw = Buffer.from(data)
  const d = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), raw.subarray(0, IV))
  d.setAuthTag(raw.subarray(IV, IV + TAG))
  return Buffer.concat([d.update(raw.subarray(IV + TAG)), d.final()]).toString('utf8')
}
