/**
 * Removals the page started on its own, that an open has to wait for: a "Watch" on a release whose
 * Tracks look is being removed (`probe.svelte.ts`) would get the torrent that job is taking apart.
 * `addTorrent` marks itself as resolving first and then waits here, so a removal is either finished
 * before the add or sees the resolve and holds back. What is registered carries a deadline: an
 * unbounded wait would stop every torrent from opening (docs/rules/catalog.md).
 *
 * A leaf, so `session.ts` and `probe.svelte.ts` can both import it.
 */

let pending: Promise<unknown> = Promise.resolve();

/// Run `removal` with every later open waiting for it to settle, however it settles.
export function whileForgetting<T>(removal: Promise<T>): Promise<T> {
  const settled = removal.then(
    () => undefined,
    () => undefined,
  );
  pending = Promise.all([pending, settled]);
  return removal;
}

/// Settles once every removal started so far has.
export function forgettingDone(): Promise<unknown> {
  return pending;
}
