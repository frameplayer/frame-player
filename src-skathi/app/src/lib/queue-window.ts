/**
 * The arithmetic of a queue longer than mpv's playlist is given: the stretch of it mpv holds, and the rows of a
 * long list that are drawn (`QueueMenu.svelte`).
 *
 * Pure.
 */

/** The stretch `[from, to)` of `count` entries to hold around the one at `at`: `limit` at most, as many before it as after where there are. */
export function windowAround(count: number, at: number, limit: number): [number, number] {
  const from = Math.max(0, Math.min(at - Math.floor(limit / 2), count - limit));
  return [from, Math.min(count, from + limit)];
}

/**
 * The part of that stretch mpv may be given: up to the nearest entry on either side that it cannot open by itself
 * (`apart`). It goes on by itself when a file fails, and would run through those entries without a word.
 */
export function heldAround(count: number, at: number, limit: number, apart: (i: number) => boolean): [number, number] {
  let [from, to] = windowAround(count, at, limit);
  for (let i = at - 1; i >= from; i--) if (apart(i)) from = i + 1;
  for (let i = at + 1; i < to; i++) if (apart(i)) to = i;
  return [from, to];
}

/** The place `offset` from `at` among `count`, round the ends when the queue repeats; null for none. */
export function placeFrom(count: number, at: number, offset: number, wraps: boolean): number | null {
  const to = at + offset;
  if (to >= 0 && to < count) return to;
  return wraps && count > 0 ? ((to % count) + count) % count : null;
}

/** The list with the entry at `from` standing at `to`. */
export function movedTo<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** The rows to draw, `[from, to)`, of `count` rows each `row` high, scrolled to `top` in a box `height` high, with `spare` more each way. */
export function rowsInSight(count: number, row: number, top: number, height: number, spare = 8): [number, number] {
  if (count <= 0) return [0, 0];
  const last = count - 1;
  const from = Math.min(last, Math.max(0, Math.floor(top / row) - spare));
  return [from, Math.min(count, Math.max(from + 1, Math.ceil((top + height) / row) + spare))];
}

/** The places of the titles that hold every word typed, in their own order. Nothing typed is all. */
export function titlesWith(titles: readonly string[], typed: string): number[] {
  const words = typed.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return titles.flatMap((title, i) => {
    const low = words.length ? title.toLocaleLowerCase() : '';
    return words.every((w) => low.includes(w)) ? [i] : [];
  });
}
