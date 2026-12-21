/** What the owner is told of a report in Telegram (feedback/notice.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import worker from '../feedback/index.ts'
import { noticeText, type Notice } from '../feedback/notice.ts'

const NOTICE: Notice = {
  id: '7K3M9QTX',
  kind: 'problem',
  version: '2.0.0-beta.117',
  os: 'macOS 26.5',
  message: 'The sound stops after a seek.',
  hasEmail: true,
  reportBytes: 40_000,
}

test('a notice says what arrived and how to read it', () => {
  const text = noticeText(NOTICE)
  assert.match(text, /^🐞 Problem 7K3M9QTX\n2\.0\.0-beta\.117 · macOS 26\.5 · left an email · report 39 KB\n\nThe sound stops/)
  assert.match(text, /\nbun run feedback get 7K3M9QTX$/)
  assert.match(noticeText({ ...NOTICE, kind: 'request', hasEmail: false, reportBytes: 0 }), /^💡 Idea 7K3M9QTX\n2\.0\.0-beta\.117 · macOS 26\.5\n/)
  assert.match(noticeText({ ...NOTICE, message: '' }), /the report alone/)
  assert.match(noticeText(NOTICE, true), /last notice today/)
})

test('the words are cut whole and lose what hides or reorders text', () => {
  const long = noticeText({ ...NOTICE, message: '😀'.repeat(1001) })
  assert.equal([...long].filter((c) => c === '😀').length, 1000)
  assert.ok(long.includes('😀…') && long.length < 4096)
  assert.ok(noticeText({ ...NOTICE, message: 'a\u202eb\u200bc\u0007\r\n\n\n\nd' }).includes('\nabc\n\nd\n'))
  assert.ok(noticeText({ ...NOTICE, message: 'a\u2028b\u2029c' }).includes('\na\nb\nc\n'))
})

/** A database that counts, a bucket that keeps, and Telegram as `telegram` answers. */
async function submit(options: { sent?: number; token?: string; telegram?: () => Promise<Response> }) {
  const calls: { url: string; body: { chat_id: string; text: string } }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(init.body as string) })
    return options.telegram ? options.telegram() : new Response('{}')
  }) as typeof fetch
  const statement = (sql: string) => {
    let bound: unknown[] = []
    const s = {
      bind: (...values: unknown[]) => ((bound = values), s),
      first: async () => {
        if (sql.startsWith('SELECT salt')) return { salt: 'x' }
        if (sql.startsWith('INSERT INTO seen')) return { n: bound[1] === 'telegram' ? (options.sent ?? 0) + 1 : 1 }
        return null
      },
      run: async () => ({}),
    }
    return s
  }
  const waits: Promise<unknown>[] = []
  const env = { DB: { prepare: statement, batch: async () => ({}) }, BODIES: { put: async () => ({}) }, TELEGRAM_BOT_TOKEN: options.token ?? '1:t', TELEGRAM_CHAT_ID: '5' }
  const request = new Request('https://feedback/submit', {
    method: 'POST',
    headers: { 'x-client-ip': '192.0.2.1' },
    body: JSON.stringify({ kind: 'problem', message: 'It stops', email: 'anna@example.com', report: 'LOG LINE', version: '2.0.0', os: 'macOS 26' }),
  })
  try {
    const res = await worker.fetch(request, env as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) })
    await Promise.all(waits)
    return { status: res.status, calls }
  } finally {
    globalThis.fetch = real
  }
}

test('a stored report is told of, without its email and its log', async () => {
  const { status, calls } = await submit({})
  assert.equal(status, 201)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.chat_id, '5')
  assert.match(calls[0].body.text, /It stops/)
  assert.doesNotMatch(JSON.stringify(calls[0].body), /anna|LOG LINE/)
})

test('the sender has an id whatever Telegram does, and a flood is told of once', async () => {
  for (const telegram of [async () => new Response('', { status: 500 }), async () => Promise.reject(new Error('down'))]) {
    assert.equal((await submit({ telegram })).status, 201)
  }
  for (const token of ['', 'off']) assert.deepEqual(await submit({ token }), { status: 201, calls: [] })
  assert.match((await submit({ sent: 49 })).calls[0].body.text, /last notice today/)
  assert.deepEqual(await submit({ sent: 50 }), { status: 201, calls: [] })
})
