/** What a magnet's own text says. */

export function isMagnet(src: string): boolean {
  return /^magnet:/i.test(src.trim());
}

/**
 * A magnet that names no tracker: its swarm can be looked for through the DHT alone. An indexer
 * gives these for sites whose tracker answers registered users only, and most of the seeders it
 * counts are behind that tracker.
 */
export function isBareMagnet(src: string): boolean {
  if (!isMagnet(src)) return false;
  // By parameter, as librqbit's `Magnet::parse` reads it: a title in `dn` may hold "?tr=" of its
  // own.
  const query = src.slice(src.indexOf('?') + 1).split('#')[0];
  return !new URLSearchParams(query).getAll('tr').some(Boolean);
}
