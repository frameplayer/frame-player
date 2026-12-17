/**
 * Whether the mirror's key may be sent to this address: it is worth something
 * to whoever sees it on the way, so plain `ws://` is for this machine only.
 */
export function keepsTheKey(address: string): boolean {
  if (!URL.canParse(address)) return false
  // Parsed, because `ws://localhost:@example.com` begins as if it were local.
  const { protocol, hostname, username, password } = new URL(address)
  if (username || password || address.includes('@')) return false
  return protocol === 'wss:' || (protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
}
