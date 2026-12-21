/**
 * A crash report of Frame Player 2, as it arrives, as it is checked, and as
 * Sentry is given it: pure, so `crash-report.test.ts` holds it to the player's
 * side (`src-skathi/src/crash.rs`) through `src-skathi/shared/crash-report.json`.
 *
 * Every field is from a closed list or a narrow pattern, and a body with one
 * that is not known here is refused rather than trimmed. The one text is
 * `message`: the player sends a panic's words only when they are a literal of
 * its code. Anybody can post here, though, so it is untrusted text for whoever
 * reads the issue, a person or an agent.
 */
import { PLATFORMS, VERSION } from './report.ts'

interface CrashImage {
  name: string
  debugId: string
  codeId: string | null
  addr: string
  size: number
}

export interface CrashReport {
  v: 1
  /** Random, of this report alone: one that arrives twice is counted once. */
  id: string
  kind: 'panic'
  version: string
  platform: (typeof PLATFORMS)[number]
  os: string
  arch: 'arm64' | 'x86_64'
  message: string | null
  file: string
  line: number
  /** Return addresses, the innermost first. */
  frames: string[]
  images: CrashImage[]
}

const FIELDS = ['v', 'id', 'kind', 'version', 'platform', 'os', 'arch', 'message', 'file', 'line', 'frames', 'images']
const IMAGE_FIELDS = ['name', 'debugId', 'codeId', 'addr', 'size']
/** A file of the code: never from a root, and never up out of a folder. */
const PLACE = /^(?!\.\.?(\/|$))[\w.+-]+(\/(?!\.\.?(\/|$))[\w.+-]+)*$/
const ADDRESS = /^0x[0-9a-f]{1,16}$/

const matches = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value)
const whole = (value: unknown, max: number) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max

function isImage(value: unknown): value is CrashImage {
  if (typeof value !== 'object' || value === null) return false
  const i = value as Record<string, unknown>
  return (
    Object.keys(i).every((k) => IMAGE_FIELDS.includes(k)) &&
    matches(i.name, /^[\w.+-]{1,80}$/) &&
    matches(i.debugId, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(-[0-9a-f]{1,8})?$/) &&
    (i.codeId === null || matches(i.codeId, /^[0-9a-f]{9,16}$/)) &&
    matches(i.addr, ADDRESS) &&
    whole(i.size, 2 ** 32)
  )
}

/** The report, or the name of what is wrong with it. */
export function readCrash(body: unknown): CrashReport | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'not an object'
  const b = body as Record<string, unknown>
  if (Object.keys(b).some((k) => !FIELDS.includes(k))) return 'unknown field'
  if (b.v !== 1) return 'v'
  if (!matches(b.id, /^[0-9a-f]{32}$/)) return 'id'
  if (b.kind !== 'panic') return 'kind'
  if (!matches(b.version, VERSION)) return 'version'
  if (!PLATFORMS.includes(b.platform as never)) return 'platform'
  if (!matches(b.os, /^\d{1,3}(\.\d{1,6}){0,3}$/)) return 'os'
  if (b.arch !== 'arm64' && b.arch !== 'x86_64') return 'arch'
  if (b.message !== null && !matches(b.message, /^\P{Cc}{0,400}$/u)) return 'message'
  if (!matches(b.file, PLACE) || b.file.length > 200) return 'file'
  if (!whole(b.line, 1_000_000)) return 'line'
  if (!Array.isArray(b.frames) || b.frames.length > 100 || !b.frames.every((f) => matches(f, ADDRESS))) return 'frames'
  if (!Array.isArray(b.images) || b.images.length > 100 || !b.images.every(isImage)) return 'images'
  return b as unknown as CrashReport
}

/** Where a DSN's events go, and the header they go with. Null for one that is not a DSN. */
export function readDsn(dsn: string): { url: string; auth: string } | null {
  const m = /^https:\/\/([0-9a-f]+)@([\w.-]+)\/(\d+)$/.exec(dsn.trim())
  if (!m) return null
  return { url: `https://${m[2]}/api/${m[3]}/envelope/`, auth: `Sentry sentry_version=7, sentry_client=frame-player-crash/1, sentry_key=${m[1]}` }
}

/** The event, in the one-event envelope Sentry takes. */
export function envelope(r: CrashReport): string {
  const place = `${r.file}:${r.line}`
  const event = {
    event_id: r.id,
    // Frames that are only addresses, which Sentry finds in the symbols the release uploaded.
    platform: 'native',
    level: 'error',
    release: `frame-player-2@${r.version}`,
    environment: r.version.includes('-beta.') ? 'beta' : 'release',
    transaction: place,
    // One issue per place. By its words where there are any: a line moves with every release.
    fingerprint: ['panic', r.file, r.message ?? String(r.line)],
    exception: {
      values: [
        {
          type: 'panic',
          value: r.message ?? `at ${place} (its words were not sent)`,
          stacktrace: {
            // Every one is where a call returns to, the first too: the stack was read by a function on it.
            instruction_addr_adjustment: 'all',
            frames: r.frames.map((f) => ({ instruction_addr: f })).reverse(),
          },
        },
      ],
    },
    debug_meta: {
      images: r.images.map((i) => ({
        type: r.platform === 'macos' ? 'macho' : 'pe',
        code_file: i.name,
        debug_id: i.debugId,
        ...(i.codeId ? { code_id: i.codeId } : {}),
        image_addr: i.addr,
        image_size: i.size,
        arch: r.arch,
      })),
    },
    contexts: {
      os: { type: 'os', name: r.platform === 'macos' ? 'macOS' : 'Windows', version: r.os },
      device: { type: 'device', arch: r.arch },
    },
    // Nothing is known of the sender, and Sentry is not to guess it from the connection, which is ours.
    sdk: { name: 'frame-player.crash', version: '1', settings: { infer_ip: 'never' } },
  }
  return [{ event_id: r.id }, { type: 'event' }, event].map((part) => JSON.stringify(part)).join('\n') + '\n'
}
