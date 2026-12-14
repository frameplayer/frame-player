/**
 * The relay on Workers: what stands in front of the rooms (`object.ts`). The
 * upgrade, the invitation page and the checks; nothing here holds a room.
 *
 * **Which object a socket belongs to has to be known before it is accepted**,
 * because a socket cannot be handed on afterwards, and the code is in the
 * player's `hello`, which comes after. So there are two ways in:
 *
 * - `/ws?room=CODE`, or `/ws?room=new` to make one: the upgrade goes to the
 *   room itself and this worker is done. What a current player asks for; an
 *   older relay ignores the parameter.
 * - `/ws` alone, from every player before that: the socket is accepted here,
 *   its `hello` read, and everything after it passed on to the room over a
 *   second socket, for as long as the first one lives.
 */

import { visitorAddress } from '../visitor.ts'
import type { RelayEnv } from './object.ts'
import { favicon, joinPage, languageOf } from './page.ts'
import { bytes, MAX_FRAME_BYTES, newCode, normalizeCode, parseClient, Refusal } from './protocol.ts'

export { RoomObject } from './object.ts'

const HANDSHAKE_TIMEOUT = 10_000
/** What a player may send before its room has answered: the room's own burst. */
const EARLY_FRAMES = 40

const TEXT = { 'content-type': 'text/plain; charset=utf-8' }

const INDEX = `Frame Player watch-together relay.

A room is kept, encrypted, for as long as somebody is in it and a few minutes
after, and then its key is deleted. No media passes through here, only the
shared timeline.
`

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed\n', { status: 405, headers: { ...TEXT, allow: 'GET, HEAD' } })
    }
    if (url.pathname === '/ws') return websocket(request, env, ctx, url.searchParams.get('room'))
    if (/^\/j\/[^/]+$/.test(url.pathname)) return invitation(request, env, url)
    if (url.pathname === '/healthz') return new Response('ok\n', { headers: TEXT })
    if (url.pathname === '/') return new Response(INDEX, { headers: TEXT })
    if (url.pathname === '/favicon.svg') {
      return new Response(favicon, {
        headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=604800' },
      })
    }
    return new Response('404 page not found\n', { status: 404, headers: TEXT })
  },
} satisfies ExportedHandler<RelayEnv>

// ---- the socket -------------------------------------------------------------

async function websocket(request: Request, env: RelayEnv, ctx: ExecutionContext, hint: string | null) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('expected a websocket\n', { status: 426, headers: { ...TEXT, upgrade: 'websocket' } })
  }
  const address = visitorAddress(request, env.RELAY_MIRROR_KEY)
  const code = hint === 'new' ? '' : normalizeCode(hint ?? '')
  // One past its limit is refused here, after its `hello` as everywhere, and
  // costs no object anything.
  let allowed: boolean | null = null
  if (hint === 'new' || code) {
    allowed = (await env.JOINS.limit({ key: address })).success
    if (allowed) return reach(env, code)
  }
  const { 0: client, 1: server } = new WebSocketPair()
  // A binary frame would come as a Blob, which nothing here reads.
  server.binaryType = 'arraybuffer'
  server.accept()
  ctx.waitUntil(relay(server, env, address, allowed))
  return new Response(null, { status: 101, webSocket: client })
}

/** The upgrade to a room's object; an empty code draws one nobody holds. */
async function reach(env: RelayEnv, code: string): Promise<Response> {
  for (let tries = 0; tries < 8; tries++) {
    const room = code || newCode()
    const query = new URLSearchParams({ room, create: code ? '0' : '1' })
    const response = await env.ROOM.get(env.ROOM.idFromName(room)).fetch(`https://room/?${query}`, {
      headers: { upgrade: 'websocket' },
    })
    if (response.status !== 409) return response
  }
  return new Response('busy\n', { status: 503, headers: TEXT })
}

/**
 * A player that named no room in its address: read its `hello`, then pass
 * messages both ways. `allowed` is the join limit's answer where it has been asked.
 */
async function relay(player: WebSocket, env: RelayEnv, address: string, allowed: boolean | null) {
  const early: (string | ArrayBuffer)[] = []
  let room: WebSocket | null = null
  let closed = false
  let first: ((data: string | ArrayBuffer | null) => void) | null = null
  player.addEventListener('message', ({ data }) => {
    if (first) {
      first(data)
      first = null
    } else if (room) pass(room, data)
    else if (closed) return
    else if (early.length < EARLY_FRAMES && sizeOf(data) <= MAX_FRAME_BYTES) early.push(data)
    else {
      closed = true
      end(player, 1009, 'message too big')
    }
  })
  const gone = () => {
    closed = true
    first?.(null)
    // Any close: only a `bye` is somebody leaving, and that is a message.
    if (room) end(room, 1000, '')
  }
  player.addEventListener('close', gone)
  player.addEventListener('error', gone)

  const refuse = (code: string) => {
    if (closed) return
    player.send(JSON.stringify({ t: 'error', code, message: '' }))
    end(player, 1008, code)
  }
  const hello = await new Promise<string | ArrayBuffer | null>((resolve) => {
    first = resolve
    setTimeout(() => {
      first = null
      resolve(null)
    }, HANDSHAKE_TIMEOUT)
  })
  // Nothing said: closed without a word, for the reason `object.ts` gives.
  if (hello === null) return end(player, 1001, '')
  const text = typeof hello === 'string' ? hello : new TextDecoder().decode(hello)
  if (bytes(text) > MAX_FRAME_BYTES) return end(player, 1009, 'message too big')
  try {
    const msg = parseClient(text)
    if (msg.t !== 'hello') throw new Refusal('bad_message')
    if (!(allowed ?? (await env.JOINS.limit({ key: address })).success)) throw new Refusal('rate_limited')
    const response = await reach(env, msg.room)
    if (!response.webSocket) throw new Refusal('busy')
    room = response.webSocket
  } catch (e) {
    if (!(e instanceof Refusal)) throw e
    return refuse(e.message)
  }
  room.binaryType = 'arraybuffer'
  room.accept()
  room.addEventListener('message', ({ data }) => pass(player, data))
  room.addEventListener('close', ({ code, reason }) => end(player, code, reason))
  room.addEventListener('error', () => end(player, 1011, ''))
  if (closed) return end(room, 1000, '')
  pass(room, hello)
  for (const data of early.splice(0)) pass(room, data)
}

const sizeOf = (data: string | ArrayBuffer) => (typeof data === 'string' ? bytes(data) : data.byteLength)

function pass(to: WebSocket, data: string | ArrayBuffer) {
  try {
    to.send(data)
  } catch {
    // Closed; its own close event takes the other one down.
  }
}

/** Close with the other side's code, or with a plain one where it may not be repeated. */
function end(ws: WebSocket, code: number, reason: string) {
  const sendable = code === 1000 || (code >= 1007 && code <= 1014) || (code >= 1001 && code <= 1003)
  try {
    ws.close(sendable ? code : 1011, reason)
  } catch {
    // Already closed.
  }
}

// ---- the invitation ---------------------------------------------------------

async function invitation(request: Request, env: RelayEnv, url: URL): Promise<Response> {
  let typed = ''
  try {
    typed = decodeURIComponent(url.pathname.slice('/j/'.length))
  } catch {
    // Not an escape: not a code either.
  }
  const code = normalizeCode(typed)
  if (!code) return new Response('not a room code\n', { status: 404, headers: TEXT })
  // Past its budget an address is not told whether the room exists, so the
  // page cannot be used to walk the codes. See `serveJoinPage` in page.go.
  const { success } = await env.PROBES.limit({ key: visitorAddress(request, env.RELAY_MIRROR_KEY) })
  const gone = success && !(await env.ROOM.get(env.ROOM.idFromName(code)).exists())
  const language = languageOf(request.headers.get('accept-language') ?? '')
  return new Response(joinPage(code, language, url.searchParams.get('v'), gone), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      vary: 'Accept-Language, User-Agent',
    },
  })
}
