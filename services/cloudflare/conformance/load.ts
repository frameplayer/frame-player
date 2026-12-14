/**
 * Rooms of people watching a film, for measuring what they cost.
 *
 *   CONFORMANCE_MIRROR_KEY=… node conformance/load.ts wss://relay.example <rooms> <members> <minutes> [--old]
 *
 * Each member does what the player does (`src/lib/sync/wire.svelte.ts`): eight
 * pings half a second apart, then one every ten seconds; not ready for a few
 * seconds at the start; a goodbye at the end. Each room pauses or seeks about
 * once in five minutes. `--old` joins as a player that does not name its room in
 * the address. Then `bun run usage <from> <to>` with the times this prints, a
 * few minutes later, when the analytics have caught up.
 */

export {}

const args = process.argv.slice(2) as string[]
const [base, rooms, members, minutes] = args.filter((a) => !a.startsWith('--'))
const old = args.includes('--old')
const key = process.env.CONFORMANCE_MIRROR_KEY
if (!base || !rooms || !members || !minutes || !key) {
  console.error('usage: CONFORMANCE_MIRROR_KEY=… node conformance/load.ts <relay> <rooms> <members> <minutes> [--old]')
  process.exit(2)
}

// The key is worth something to whoever sees it on the way.
if (!base.startsWith('wss://') && !/^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(base)) {
  console.error('a relay that is not on this machine has to be wss://')
  process.exit(2)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = Date.now() + Number(minutes) * 60_000
const count = { sent: 0, heard: 0, lost: 0 }
const trips: number[] = []

async function member(room: string, host: boolean, n: number): Promise<string> {
  const query = old ? '' : `?room=${room || 'new'}`
  const ws = new WebSocket(`${base}/ws${query}`, {
    headers: { 'x-frame-player-mirror-key': key, 'x-frame-player-visitor-ip': `2001:db8:1::${n.toString(16)}` },
  } as never)
  const send = (m: object) => {
    if (ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(m))
    count.sent += 1
  }
  let over = false
  ws.onopen = () => send({ t: 'hello', ver: 1, room, name: `viewer ${n}`, app: 'fp1/load', caps: ['resume'] })
  const code = await new Promise<string>((resolve, reject) => {
    ws.onerror = (e) => reject(new Error((e as ErrorEvent).message))
    let refused = 'closed before a welcome'
    ws.onclose = () => {
      reject(new Error(`viewer ${n}: ${refused}`)) // Nothing after a welcome.
      if (!over) count.lost += 1
    }
    ws.onmessage = (e) => {
      count.heard += 1
      const m = JSON.parse(String(e.data))
      if (m.t === 'welcome') resolve(m.room)
      if (m.t === 'error') {
        refused = m.code
        console.error(`viewer ${n}: ${m.code}`)
      }
      if (m.t === 'pong') trips.push(Date.now() - m.c)
    }
  })
  void (async () => {
    for (let i = 0; i < 8; i++) {
      send({ t: 'ping', c: Date.now() })
      await sleep(500)
    }
    send({ t: 'ready', ready: true })
    const content = { kind: 'url', url: 'https://example.org/film', title: 'A film', duration: 7200 }
    const started = Date.now()
    let paused = false
    const play = () =>
      send({ t: 'timeline', timeline: { content, tracks: null, paused, position: (Date.now() - started) / 1000, speed: 1, at: 0, rev: 0, by: '' } })
    if (host) play()
    let next = Date.now() + Math.random() * 300_000
    while (Date.now() < until) {
      await sleep(10_000)
      send({ t: 'ping', c: Date.now() })
      if (host && Date.now() > next) {
        paused = !paused
        play()
        next = Date.now() + (paused ? 20_000 : 300_000)
      }
    }
    over = true
    send({ t: 'bye' })
  })()
  return code
}

const from = new Date()
let n = 0
for (let r = 0; r < Number(rooms); r++) {
  const code = await member('', true, ++n)
  for (let m = 1; m < Number(members); m++) await member(code, false, ++n)
}
await sleep(until - Date.now() + 15_000)
trips.sort((a, b) => a - b)
console.log(`${n} viewers in ${rooms} rooms, ${minutes} minutes: ${count.sent} sent, ${count.heard} heard, ${count.lost} connections lost`)
console.log(`round trip: median ${trips[trips.length >> 1]} ms, 99 % within ${trips[Math.floor(trips.length * 0.99)]} ms`)
console.log(`bun run usage ${from.toISOString()} ${new Date(Date.now() + 60_000).toISOString()}`)
process.exit(0)
