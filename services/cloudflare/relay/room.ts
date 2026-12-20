/**
 * A room: `services/relay/room.go` in TypeScript, method for method. The rules
 * and the failures behind them are written there; a change to one is a change
 * to both, and `vectors.test.ts` is what notices when it was not.
 *
 * Two things are shaped differently, because of where this runs:
 *
 * - **The state is one plain JSON value** (`RoomState`). A Durable Object is
 *   evicted from memory between messages, so nothing may live only in a
 *   variable: `object.ts` stores the state after every change and hands it back.
 * - **Nothing is sent from here.** Methods collect what is to go out, and to
 *   which connection, in `outbox`; the object empties it. So the whole of the
 *   room is a function of its state, the message and the clock.
 *
 * `resuming` and `welcomed` have no counterpart. They cover a `welcome` that
 * fails to reach a resumed connection, and here the join and the send are one
 * synchronous step: there is no moment between them.
 */

import {
  newToken,
  positionAt,
  PROTOCOL_VERSION,
  Refusal,
  RELAY_CAPS,
  type ClientMsg,
  type Member,
  type ServerMsg,
  type Timeline,
  type Welcome,
} from './protocol.ts'

export const READY_GRACE = 45_000
export const READY_HOLD_MAX = 5 * 60_000
export const RESUME_WINDOW = 2 * 60_000
export const MAX_MEMBERS = 16

interface Seat {
  /** The connection this member is on. A resumed member keeps the id and changes this. */
  conn: string
  name: string
  app: string
  caps: string[]
  token: string
}

type Times = Record<string, number>

export interface RoomState {
  code: string
  members: Record<string, Seat>
  order: string[]
  host: string
  handedBy: string
  hostOnly: boolean
  shareAudio: boolean
  shareSubs: boolean
  tl: Timeline
  rev: number
  autoPaused: boolean
  away: Times
  released: Record<string, true>
  notReadySince: Times
  waitBegan: Times
  progress: Times
  reason: Record<string, string>
  link: Record<string, string>
  latest: number
  /** 0 while anyone is here; the moment the last member left otherwise. */
  emptySince: number
  lastWaiting: string
}

export type Outgoing = { conn: string; msg: ServerMsg } | { conn: string; kill: true }

export interface Hello {
  conn: string
  id: string
  name: string
  app: string
  caps: string[]
  resume: string
}

export function newRoom(code: string, now: number): RoomState {
  return {
    code,
    members: {},
    order: [],
    host: '',
    handedBy: '',
    hostOnly: false,
    shareAudio: true,
    shareSubs: false,
    tl: { content: null, tracks: null, paused: false, position: 0, speed: 1, at: now, rev: 0, by: '' },
    rev: 0,
    autoPaused: false,
    away: {},
    released: {},
    notReadySince: {},
    waitBegan: {},
    progress: {},
    reason: {},
    link: {},
    latest: 0,
    emptySince: now,
    lastWaiting: '',
  }
}

export class Room {
  readonly s: RoomState
  outbox: Outgoing[] = []

  constructor(state: RoomState) {
    this.s = state
  }

  /** `now`, or the latest moment the room has already seen if that is later. */
  private clock(now: number): number {
    return (this.s.latest = Math.max(this.s.latest, now))
  }

  /** The member a connection speaks for, or undefined once another replaced it. */
  memberOf(conn: string): string | undefined {
    return this.s.order.find((id) => this.s.members[id].conn === conn)
  }

  // ---- membership -----------------------------------------------------------

  join(c: Hello, at: number): Welcome {
    const { s } = this
    const now = this.clock(at)
    const back = c.resume && s.order.find((id) => s.members[id].token === c.resume)
    if (back) {
      const since = s.away[back]
      if (since === undefined || now - since <= RESUME_WINDOW) return this.resume(c, back, now)
      this.remove(back, now)
    }
    if (s.order.length >= MAX_MEMBERS) throw new Refusal('room_full')
    s.members[c.id] = { conn: c.conn, name: c.name, app: c.app, caps: c.caps, token: newToken() }
    s.order.push(c.id)
    s.emptySince = 0
    if (!s.host) s.host = c.id
    s.notReadySince[c.id] = now
    s.waitBegan[c.id] = now
    const w = this.welcome(c.id, now)
    this.reconcileReady(now)
    this.broadcastMembers(now)
    return w
  }

  private resume(c: Hello, id: string, now: number): Welcome {
    const { s } = this
    const old = s.members[id]
    s.members[id] = { conn: c.conn, name: c.name, app: c.app, caps: c.caps, token: old.token }
    delete s.away[id]
    s.emptySince = 0
    if (!s.host) s.host = id
    if (old.conn !== c.conn) this.outbox.push({ conn: old.conn, kill: true })
    const w = this.welcome(id, now)
    this.reconcileReady(now)
    this.broadcastMembers(now)
    return w
  }

  private welcome(id: string, now: number): Welcome {
    const { s } = this
    return {
      t: 'welcome',
      ver: PROTOCOL_VERSION,
      room: s.code,
      me: id,
      host: s.host,
      hostOnly: s.hostOnly,
      shareAudio: s.shareAudio,
      shareSubs: s.shareSubs,
      members: this.memberList(now),
      timeline: s.tl,
      waiting: this.waiting(now),
      caps: RELAY_CAPS,
      resume: s.members[id].token,
      now,
    }
  }

  /** Somebody said goodbye. */
  leave(conn: string, at: number) {
    const now = this.clock(at)
    const id = this.memberOf(conn)
    if (id) this.remove(id, now)
  }

  /** A connection lost without a goodbye: the seat is held for `RESUME_WINDOW`. */
  drop(conn: string, at: number) {
    const { s } = this
    const now = this.clock(at)
    const id = this.memberOf(conn)
    if (!id || id in s.away) return
    if (!s.members[id].caps.includes('resume')) {
      this.remove(id, now)
      return
    }
    s.away[id] = now
    if (this.connected() === 0) this.pauseEmpty(now)
    this.reconcileReady(now)
    this.broadcastMembers(now)
  }

  private connected(): number {
    return this.s.order.length - Object.keys(this.s.away).length
  }

  private pauseEmpty(now: number) {
    const { s } = this
    s.autoPaused = false
    if (s.tl.content === null || s.tl.paused) return
    this.stamp({ ...s.tl, position: positionAt(s.tl, now), paused: true }, '', now)
  }

  private remove(id: string, now: number) {
    const { s } = this
    for (const map of [s.members, s.away, s.released, s.notReadySince, s.waitBegan, s.progress, s.reason, s.link]) {
      delete map[id]
    }
    s.order = s.order.filter((m) => m !== id)
    if (s.host === id) {
      const back = s.handedBy in s.members && !(s.handedBy in s.away)
      s.host = back ? s.handedBy : (s.order.find((m) => !(m in s.away)) ?? '')
      s.handedBy = ''
    }
    if (s.order.length === 0) {
      s.emptySince = now
      this.pauseEmpty(now)
      return
    }
    if (this.connected() === 0) this.pauseEmpty(now)
    this.reconcileReady(now)
    this.broadcastMembers(now)
  }

  private memberList(now: number): Member[] {
    const { s } = this
    return s.order.map((id) => {
      const { name, app, caps } = s.members[id]
      return {
        id,
        name,
        ready: this.ready(id, now),
        ...(id in s.away && { away: true }),
        ...(s.reason[id] && { reason: s.reason[id] }),
        ...(s.link[id] && { link: s.link[id] }),
        ...(this.late(id, now) && { late: true }),
        ...(app && { app }),
        ...(caps.length && { caps }),
      }
    })
  }

  private ready(id: string, now: number): boolean {
    const { s } = this
    return !(id in s.notReadySince) || id in s.released || id in s.away || this.expired(id, now)
  }

  private expired(id: string, now: number): boolean {
    const { s } = this
    // Only asked of a member who is waiting; an absent clock has run out, as a
    // zero time has in Go.
    return now - (s.notReadySince[id] ?? 0) > READY_GRACE || now - (s.waitBegan[id] ?? 0) > READY_HOLD_MAX
  }

  private late(id: string, now: number): boolean {
    const { s } = this
    return id in s.notReadySince && !(id in s.away) && (id in s.released || this.expired(id, now))
  }

  private waiting(now: number): string[] {
    return this.s.order.filter((id) => !this.ready(id, now))
  }

  // ---- the timeline ---------------------------------------------------------

  private stamp(next: Timeline, by: string, now: number) {
    const { s } = this
    s.rev += 1
    s.tl = { ...next, rev: s.rev, at: now, by }
    this.sendAll({ t: 'timeline', ...s.tl })
  }

  setTimeline(conn: string, next: Timeline, at: number) {
    const { s } = this
    const now = this.clock(at)
    const from = this.memberOf(conn)
    if (!from) return
    if (s.hostOnly && from !== s.host) {
      this.outbox.push({ conn, msg: { t: 'timeline', ...s.tl } })
      throw new Refusal('not_allowed')
    }
    s.autoPaused = false
    const changed = JSON.stringify(next.content) !== JSON.stringify(s.tl.content)
    const forgiven = changed && Object.keys(s.released).length > 0
    if (changed) {
      for (const id in s.notReadySince) {
        if (id in s.released || this.expired(id, now)) {
          s.notReadySince[id] = now
          s.waitBegan[id] = now
        }
      }
      s.released = {}
    }
    this.stamp(next, from, now)
    this.reconcileReady(now)
    if (forgiven) this.broadcastMembers(now)
  }

  setReady(conn: string, m: Pick<ClientMsg, 'ready' | 'reason' | 'link' | 'progress'>, at: number) {
    const { s } = this
    const now = this.clock(at)
    const id = this.memberOf(conn)
    if (!id) return
    const was = this.ready(id, now)
    const wasLate = this.late(id, now)
    if (m.ready) {
      if (id in s.notReadySince && !(id in s.away) && this.expired(id, now)) s.released[id] = true
      delete s.notReadySince[id]
      delete s.progress[id]
      delete s.waitBegan[id]
    } else if (!(id in s.notReadySince)) {
      s.notReadySince[id] = now
      s.waitBegan[id] = now
      s.progress[id] = m.progress
    } else {
      let moved = m.reason !== (s.reason[id] ?? '')
      if (m.progress !== 0 && m.progress !== (s.progress[id] ?? 0)) {
        moved = true
        s.progress[id] = m.progress
      }
      if (moved && !(id in s.released) && !this.expired(id, now)) s.notReadySince[id] = now
    }
    let changed = was !== this.ready(id, now) || wasLate !== this.late(id, now)
    if (setOrDelete(s.reason, id, m.reason)) changed = true
    if (setOrDelete(s.link, id, m.link)) changed = true
    if (!changed) return
    this.reconcileReady(now)
    this.broadcastMembers(now)
  }

  keepWaiting(conn: string, id: string, at: number) {
    const { s } = this
    const now = this.clock(at)
    const from = this.memberOf(conn)
    if (!from) return
    if (from !== s.host) throw new Refusal('not_allowed')
    if (!Object.hasOwn(s.members, id)) return
    const wasReleased = id in s.released
    delete s.released[id]
    if (!(id in s.notReadySince)) {
      if (wasReleased) this.broadcastMembers(now)
      return
    }
    s.notReadySince[id] = now
    s.waitBegan[id] = now
    this.reconcileReady(now)
    this.broadcastMembers(now)
  }

  transferHost(conn: string, to: string, at: number) {
    const { s } = this
    const now = this.clock(at)
    const from = this.memberOf(conn)
    if (!from) return
    if (from !== s.host) throw new Refusal('not_allowed')
    if (!Object.hasOwn(s.members, to) || to === s.host || to in s.away) return
    s.handedBy = from
    s.host = to
    this.broadcastMembers(now)
  }

  /** One member's words to another, or to everybody else: handed on, never kept. */
  signal(conn: string, to: string, data: string) {
    const { s } = this
    const from = this.memberOf(conn)
    if (!from) return
    const msg: ServerMsg = { t: 'signal', from, data }
    for (const id of s.order) {
      if (id === from || (to !== '' && id !== to) || id in s.away) continue
      this.outbox.push({ conn: s.members[id].conn, msg })
    }
  }

  setMode(conn: string, m: Pick<ClientMsg, 'hostOnly' | 'shareAudio' | 'shareSubs'>, at: number) {
    const { s } = this
    const now = this.clock(at)
    const from = this.memberOf(conn)
    if (!from) return
    if (from !== s.host) throw new Refusal('not_allowed')
    let changed = false
    for (const rule of ['hostOnly', 'shareAudio', 'shareSubs'] as const) {
      const v = m[rule]
      if (v === null || v === s[rule]) continue
      s[rule] = v
      changed = true
    }
    if (changed) this.broadcastMembers(now)
  }

  private reconcileReady(now: number) {
    const { s } = this
    for (const id in s.notReadySince) {
      if (!(id in s.released) && !(id in s.away) && this.expired(id, now)) s.released[id] = true
    }
    if (s.tl.content === null) return
    const waiting = this.waiting(now).length > 0
    if (waiting && !s.tl.paused) {
      this.stamp({ ...s.tl, position: positionAt(s.tl, now), paused: true }, '', now)
      s.autoPaused = true
    } else if (!waiting && s.autoPaused && s.tl.paused && this.connected() > 0) {
      this.stamp({ ...s.tl, paused: false }, '', now)
      s.autoPaused = false
    }
  }

  /** What time alone changes: a wait or a held seat running out. */
  tick(at: number) {
    const { s } = this
    const now = this.clock(at)
    const before = s.rev
    let gone = false
    // In join order, as the Go relay does it; a removal makes a new array.
    for (const id of s.order) {
      if (id in s.away && now - s.away[id] > RESUME_WINDOW) {
        this.remove(id, now)
        gone = true
      }
    }
    if (s.order.length === 0) return
    this.reconcileReady(now)
    if (gone || s.rev !== before || this.waiting(now).join() !== s.lastWaiting) this.broadcastMembers(now)
  }

  /**
   * The next moment `tick` has something to do, or Infinity. The Go relay
   * sweeps every second instead; an object that did would never be idle.
   * The comparisons it answers to are strict, hence the millisecond.
   */
  nextTick(now: number): number {
    const { s } = this
    if (s.order.length === 0) return Infinity
    // A wait can run out in the middle of an event that has no reason to say
    // so; that is the next sweep's to announce, and it is due already.
    if (this.waiting(now).join() !== s.lastWaiting) return now
    let next = Infinity
    for (const id in s.away) next = Math.min(next, s.away[id] + RESUME_WINDOW)
    for (const id in s.notReadySince) {
      if (id in s.released || id in s.away) continue
      next = Math.min(next, s.notReadySince[id] + READY_GRACE, s.waitBegan[id] + READY_HOLD_MAX)
    }
    return next + 1
  }

  // ---- sending --------------------------------------------------------------

  private broadcastMembers(now: number) {
    const { s } = this
    const waiting = this.waiting(now)
    s.lastWaiting = waiting.join()
    this.sendAll({
      t: 'members',
      members: this.memberList(now),
      host: s.host,
      hostOnly: s.hostOnly,
      shareAudio: s.shareAudio,
      shareSubs: s.shareSubs,
      waiting,
    })
  }

  private sendAll(msg: ServerMsg) {
    for (const id of this.s.order) this.outbox.push({ conn: this.s.members[id].conn, msg })
  }
}

function setOrDelete(map: Record<string, string>, id: string, v: string): boolean {
  if ((map[id] ?? '') === v) return false
  if (v) map[id] = v
  else delete map[id]
  return true
}
