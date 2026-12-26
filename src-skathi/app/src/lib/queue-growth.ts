/** Where files that appeared in a queued folder go in mpv's playlist. Pure. */

import { samePath } from './format';

/// One `loadfile`: `at` for `insert-at`, null for `append`.
export interface QueueInsert {
  path: string;
  at: number | null;
}

/**
 * The inserts that put `fresh` paths into `queue` (mpv's playlist) where they sort in `ordered` (the
 * folder): each goes in front of the first queued entry after it, or at the end. Each `at` counts the
 * inserts before it, so they are run in the order given. At most `room` are planned.
 *
 * `fresh`: not in the folder when it was last read. One that was and is not queued stays out: the viewer
 * removed it, or it fell outside the queue's limit.
 */
export function queueInserts(
  ordered: readonly string[],
  queue: readonly string[],
  fresh: (path: string) => boolean,
  room = Infinity,
): QueueInsert[] {
  const now = [...queue];
  const queued = (p: string) => now.some((q) => samePath(q, p));
  const out: QueueInsert[] = [];
  ordered.forEach((path, i) => {
    if (out.length >= room || !fresh(path) || queued(path)) return;
    const after = ordered.slice(i + 1).find(queued);
    const at = after === undefined ? -1 : now.findIndex((q) => samePath(q, after));
    if (at < 0) {
      now.push(path);
      out.push({ path, at: null });
    } else {
      now.splice(at, 0, path);
      out.push({ path, at });
    }
  });
  return out;
}
