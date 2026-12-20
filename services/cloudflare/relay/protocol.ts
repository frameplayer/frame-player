/**
 * The wire, as the Worker relay reads it: `services/relay/internal/wire` in
 * TypeScript, refusal for refusal. The reasons behind each bound are written
 * there; what is written here is only what differs between the two languages.
 *
 * `relay/vectors.test.ts` replays what the Go relay answered to the same
 * messages, so a rule changed on one side fails on the other.
 */

export const PROTOCOL_VERSION = 1

export const RELAY_CAPS = ['ready-progress', 'wait', 'host', 'member-app', 'resume', 'recreate', 'signal']

export const MAX_FRAME_BYTES = 8 << 10
const MAX_CONTENT = 4 << 10
const MAX_SIGNAL = 3 << 10
const MAX_NAME = 32
const MAX_APP = 32
const MAX_CAPS = 8
const MAX_CAP = 24
const MAX_TOKEN_BYTES = 64
const MIN_SPEED = 0.25
const MAX_SPEED = 4
const MAX_POSITION = 24 * 60 * 60

/** What is playing and how: the relay never reads either, only their size. */
export type Opaque = unknown

export interface Timeline {
  content: Opaque | null
  tracks: Opaque | null
  paused: boolean
  position: number
  speed: number
  at: number
  rev: number
  by: string
}

export interface Member {
  id: string
  name: string
  ready: boolean
  away?: true
  reason?: string
  link?: string
  late?: true
  app?: string
  caps?: string[]
}

export interface Welcome {
  t: 'welcome'
  ver: number
  room: string
  me: string
  host: string
  hostOnly: boolean
  shareAudio: boolean
  shareSubs: boolean
  members: Member[]
  timeline: Timeline
  waiting: string[]
  caps: string[]
  resume: string
  now: number
}

export type ServerMsg =
  | Welcome
  | ({ t: 'timeline' } & Timeline)
  | {
      t: 'members'
      members: Member[]
      host: string
      hostOnly: boolean
      shareAudio: boolean
      shareSubs: boolean
      waiting: string[]
    }
  | { t: 'signal'; from: string; data: string }
  | { t: 'pong'; c: number; s: number }
  | { t: 'error'; code: string; message: string }

/** Every inbound message in one shape, absent fields at their zero, as Go decodes it. */
export interface ClientMsg {
  t: string
  ver: number
  room: string
  name: string
  app: string
  caps: string[]
  resume: string
  recreate: boolean
  timeline: Timeline | null
  ready: boolean | null
  reason: string
  link: string
  progress: number
  id: string
  to: string
  data: string
  hostOnly: boolean | null
  shareAudio: boolean | null
  shareSubs: boolean | null
  c: number
}

/** A refusal. `message` is a protocol code, which is what the client is sent. */
export class Refusal extends Error {}

const bad = () => new Refusal('bad_message')

export function positionAt(t: Timeline, now: number): number {
  if (t.paused || t.content === null) return t.position
  return Math.max(0, t.position + ((now - t.at) / 1000) * t.speed)
}

// ---- decoding ---------------------------------------------------------------
//
// `encoding/json` into a struct refuses a field of the wrong type and takes a
// `null` or an absent one as the zero value. The same here, field by field, so
// that a malformed message is refused by both or by neither.

type Raw = Record<string, unknown>

function field<T>(raw: Raw, key: string, type: 'string' | 'number' | 'boolean', zero: T): T {
  const v = Object.hasOwn(raw, key) ? raw[key] : undefined
  if (v === undefined || v === null) return zero
  if (typeof v !== type) throw bad()
  return v as T
}

const str = (raw: Raw, key: string) => field(raw, key, 'string', '').toWellFormed()
const num = (raw: Raw, key: string) => field(raw, key, 'number', 0)
const flag = (raw: Raw, key: string) => field<boolean | null>(raw, key, 'boolean', null)

function int(raw: Raw, key: string): number {
  const v = num(raw, key)
  if (!Number.isInteger(v)) throw bad()
  return v
}

function object(v: unknown): Raw {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad()
  return v as Raw
}

/** Decode and validate one frame, or throw the {@link Refusal} it deserves. */
export function parseClient(text: string): ClientMsg {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw bad()
  }
  const raw = object(parsed)
  const caps = raw.caps ?? []
  if (!Array.isArray(caps) || caps.some((c) => c !== null && typeof c !== 'string')) throw bad()
  const msg: ClientMsg = {
    t: str(raw, 't'),
    ver: int(raw, 'ver'),
    room: str(raw, 'room'),
    name: str(raw, 'name'),
    app: str(raw, 'app'),
    caps: caps.map((c) => (c ?? '').toWellFormed()),
    resume: str(raw, 'resume'),
    recreate: flag(raw, 'recreate') ?? false,
    timeline: raw.timeline === undefined || raw.timeline === null ? null : parseTimeline(object(raw.timeline)),
    ready: flag(raw, 'ready'),
    reason: str(raw, 'reason'),
    link: str(raw, 'link'),
    progress: num(raw, 'progress'),
    id: str(raw, 'id'),
    to: str(raw, 'to'),
    data: str(raw, 'data'),
    hostOnly: flag(raw, 'hostOnly'),
    shareAudio: flag(raw, 'shareAudio'),
    shareSubs: flag(raw, 'shareSubs'),
    c: int(raw, 'c'),
  }
  validate(msg)
  return msg
}

function parseTimeline(raw: Raw): Timeline {
  return {
    content: raw.content ?? null,
    tracks: raw.tracks ?? null,
    paused: flag(raw, 'paused') ?? false,
    position: num(raw, 'position'),
    speed: num(raw, 'speed'),
    at: int(raw, 'at'),
    rev: int(raw, 'rev'),
    by: str(raw, 'by'),
  }
}

function validate(m: ClientMsg) {
  switch (m.t) {
    case 'hello':
      if (m.ver !== PROTOCOL_VERSION) throw new Refusal('bad_version')
      m.name = clean(m.name, MAX_NAME)
      m.app = clean(m.app, MAX_APP)
      m.caps = m.caps
        .map((c) => clean(c, MAX_CAP))
        .filter(Boolean)
        .slice(0, MAX_CAPS)
      if (bytes(m.resume) > MAX_TOKEN_BYTES) m.resume = ''
      if (trim(m.room) !== '') {
        m.room = normalizeCode(m.room)
        if (!m.room) throw bad()
      } else m.room = ''
      return
    case 'timeline': {
      const t = m.timeline
      if (!t) throw bad()
      if (bytes(JSON.stringify(t.content)) > MAX_CONTENT || bytes(JSON.stringify(t.tracks)) > MAX_CONTENT) throw bad()
      if (!(t.position >= 0 && t.position <= MAX_POSITION)) throw bad()
      if (!(t.speed >= MIN_SPEED && t.speed <= MAX_SPEED)) throw bad()
      return
    }
    case 'ready':
      if (m.ready === null) throw bad()
      m.reason = clean(m.reason, 24)
      m.link = clean(m.link, 16)
      if (!(m.progress >= 0)) m.progress = 0
      return
    case 'wait':
      if (!plausibleId(m.id)) throw bad()
      return
    case 'host':
      if (!plausibleId(m.to)) throw bad()
      return
    case 'signal':
      if (m.to !== '' && !plausibleId(m.to)) throw bad()
      if (m.data === '' || bytes(m.data) > MAX_SIGNAL) throw bad()
      return
    case 'mode':
      if (m.hostOnly === null && m.shareAudio === null && m.shareSubs === null) throw bad()
      return
    case 'ping':
    case 'bye':
      return
    default:
      throw bad()
  }
}

const encoder = new TextEncoder()
export const bytes = (s: string) => encoder.encode(s).length

const plausibleId = (id: string) => id !== '' && bytes(id) <= 2 * ID_LEN

// Go's `TrimSpace`: Unicode's White_Space, which is not quite JavaScript's set.
const trim = (s: string) => s.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')

/** No control characters (a name is shown to other people), and no longer than `max`. */
function clean(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const out = trim(s.replace(/[\x00-\x1f\x7f]/g, ''))
  return out.length <= max ? out : [...out].slice(0, max).join('')
}

// ---- codes ------------------------------------------------------------------

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_LEN = 6
const ID_LEN = 10
const TOKEN_LEN = 26

/** 32 symbols, so five random bits each and no bias. */
function random(n: number): string {
  let out = ''
  for (const b of crypto.getRandomValues(new Uint8Array(n))) out += ALPHABET[b & 31]
  return out
}

export const newCode = () => random(CODE_LEN)
export const newId = () => 'm' + random(ID_LEN)
export const newToken = () => random(TOKEN_LEN)

/** What somebody typed, as the relay stores it, or '' when it cannot be a code. */
export function normalizeCode(s: string): string {
  let out = ''
  for (const ch of trim(s).toUpperCase()) {
    if (' -_.'.includes(ch)) continue
    const c = ch === 'I' || ch === 'L' ? '1' : ch === 'O' ? '0' : ch
    if (!ALPHABET.includes(c)) return ''
    out += c
  }
  return out.length === CODE_LEN ? out : ''
}
