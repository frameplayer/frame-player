/**
 * Whether the two workers do their job at all, for the end of a deploy:
 *
 *   node smoke.ts [relay] [tmdb]
 *
 * A room opened and joined by both ways in, and one answer from TMDB. Whether
 * they do it the same way as the Go services is `conformance/`.
 */

import assert from 'node:assert/strict'

const [relay = 'wss://relay.frameplayer.app', tmdb = 'https://tmdb.frameplayer.app'] = process.argv.slice(2)
const APP = { app: 'fp1/smoke', caps: ['resume'] }

/** Joins, and gives back the code of the room and a way out. */
function join(room: string, query: string): Promise<{ room: string; members: number; leave: () => void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${relay}/ws${query}`)
    const late = setTimeout(() => reject(new Error(`no welcome from ${relay}/ws${query}`)), 15_000)
    ws.onerror = () => reject(new Error(`could not open ${relay}/ws${query}`))
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', ver: 1, room, name: 'smoke', ...APP }))
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data))
      if (m.t === 'error') reject(new Error(`refused: ${m.code}`))
      if (m.t !== 'welcome') return
      clearTimeout(late)
      resolve({ room: m.room, members: m.members.length, leave: () => ws.send(JSON.stringify({ t: 'bye' })) })
    }
  })
}

const health = await fetch(`${relay.replace(/^ws/, 'http')}/healthz`)
assert.equal(health.status, 200)

const a = await join('', '?room=new')
const b = await join(a.room, '')
assert.deepEqual([b.room, b.members], [a.room, 2], 'the second member is not in the room of the first')
a.leave()
b.leave()
console.log('the relay: a room opened by the address and joined by the hello')

// Nothing stored and nothing counted: the Go service's /health has its counters in it.
assert.deepEqual(await (await fetch(`${tmdb}/health`)).json(), { ok: true }, 'the Go service answered')

const film = await fetch(`${tmdb}/3/movie/603?language=en-US`)
assert.equal(film.status, 200, `TMDB answered ${film.status}`)
assert.equal(((await film.json()) as { id: number }).id, 603)
console.log('the TMDB proxy: a film')
// The goodbyes have to leave before the process does.
setTimeout(() => process.exit(0), 500)
