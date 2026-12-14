/**
 * The address a limit is counted by, for both workers.
 *
 * `cf-connecting-ip` is the address that reached Cloudflare. For a viewer who
 * came by the project's mirror (a proxy for networks that cut connections to
 * Cloudflare) that is the mirror's one address for all of them, so the mirror
 * names the viewer itself and proves it is the mirror with a key. Without the
 * key, or with a wrong one, both headers are ignored: anybody can send them.
 */
export function visitorAddress(request: Request, mirrorKey: string | undefined): string {
  const sent = request.headers.get('x-frame-player-mirror-key')
  if (mirrorKey && sent !== null && sameSecret(sent, mirrorKey)) {
    const visitor = (request.headers.get('x-frame-player-visitor-ip') ?? '').trim()
    if (/^[0-9a-f:.]{2,45}$/i.test(visitor) && /[.:]/.test(visitor)) return visitor
  }
  return request.headers.get('cf-connecting-ip') ?? ''
}

/** Equal strings, compared in time that does not depend on where they differ. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}
