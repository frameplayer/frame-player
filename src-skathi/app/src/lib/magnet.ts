/** What a magnet's own text says. A leaf: `source.ts` and `queue-ref.ts` both ask it. */

export function isMagnet(src: string): boolean {
  return /^magnet:/i.test(src.trim());
}

/**
 * A magnet that names no tracker, only the hash: its swarm can be looked for through the DHT alone.
 * An indexer gives these for sites whose tracker answers registered users only, and the seeders it
 * counts are then mostly behind that tracker. Measured on one title's results: 2 to 12 peers in the
 * DHT for such releases, 10 to 44 for those with trackers.
 */
export function isBareMagnet(src: string): boolean {
  if (!isMagnet(src)) return false;
  // By parameter, as the host reads it (librqbit's `Magnet::parse`: names decoded, `tr` exactly,
  // nothing past a '#'): a title in `dn` may hold "?tr=" of its own.
  const query = src.slice(src.indexOf('?') + 1).split('#')[0];
  return !new URLSearchParams(query).getAll('tr').some(Boolean);
}
