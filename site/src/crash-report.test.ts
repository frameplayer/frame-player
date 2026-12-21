/** What the activity worker takes as a crash and what Sentry is given (activity/crash.ts), against the report the player writes. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { envelope, readCrash, readDsn, type CrashReport } from '../activity/crash.ts'

/** The player's own test reads and writes this very report (`src-skathi/src/crash.rs`). */
const REPORT = JSON.parse(readFileSync(new URL('../../src-skathi/shared/crash-report.json', import.meta.url), 'utf8')) as CrashReport

test('the player’s report is taken as it is', () => {
  assert.deepEqual(readCrash(REPORT), REPORT)
  assert.equal(typeof readCrash({ ...REPORT, message: null, images: [], frames: [] }), 'object')
})

test('a field outside its pattern, missing or unknown refuses the report', () => {
  const image = REPORT.images[0]
  const wrong: [string, Record<string, unknown>][] = [
    ['v', { v: 2 }],
    ['id', { id: 'anna' }],
    ['kind', { kind: 'note' }],
    ['version', { version: '2.0.0-dev' }],
    ['platform', { platform: 'linux' }],
    ['os', { os: 'Windows 11' }],
    ['arch', { arch: 'x86' }],
    ['message', { message: 'a\nb' }],
    ['message', { message: 'x'.repeat(401) }],
    ['message', { message: undefined }],
    ['file', { file: 'C:\\Users\\anna\\x.rs' }],
    ['file', { file: '/Users/anna/x.rs' }],
    ['file', { file: '../anna/x.rs' }],
    ['file', { file: 'src/../x.rs' }],
    ['line', { line: 1.5 }],
    ['frames', { frames: ['main'] }],
    ['frames', { frames: Array(101).fill('0x1') }],
    ['images', { images: [{ ...image, name: '/Users/anna/lib.dylib' }] }],
    ['images', { images: [{ ...image, path: 'x' }] }],
    ['images', { images: [null] }],
    ['unknown field', { log: 'x' }],
  ]
  for (const [said, change] of wrong) assert.equal(readCrash({ ...REPORT, ...change }), said, JSON.stringify(change).slice(0, 60))
  for (const body of [null, [], 'x']) assert.equal(readCrash(body), 'not an object')
})

test('Sentry is given one event with the oldest call first', () => {
  const lines = envelope(REPORT).trimEnd().split('\n')
  assert.equal(lines.length, 3)
  const event = JSON.parse(lines[2])
  assert.equal(event.event_id, REPORT.id)
  assert.equal(event.release, 'frame-player-2@2.0.0-beta.118')
  assert.equal(event.environment, 'beta')
  const [value] = event.exception.values
  assert.equal(value.stacktrace.frames.at(-1).instruction_addr, REPORT.frames[0])
  assert.deepEqual(event.fingerprint, ['panic', 'src/torrent/queue.rs', 'a queue without a head'])
  assert.deepEqual(event.debug_meta.images.map((i: { type: string }) => i.type), ['pe', 'pe'])
  // Without its words: said so, and grouped by the line.
  const silent = JSON.parse(envelope({ ...REPORT, message: null }).split('\n')[2])
  assert.match(silent.exception.values[0].value, /queue\.rs:42/)
  assert.equal(silent.fingerprint[2], '42')
})

test('a DSN is read, and anything else is none', () => {
  const read = readDsn('https://0a1b@o1.ingest.de.sentry.io/23\n')
  assert.equal(read?.url, 'https://o1.ingest.de.sentry.io/api/23/envelope/')
  assert.match(read?.auth ?? '', /sentry_key=0a1b$/)
  for (const dsn of ['', 'https://o1.ingest.de.sentry.io/23', 'http://0a1b@x/1']) assert.equal(readDsn(dsn), null)
})
