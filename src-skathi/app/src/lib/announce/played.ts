/**
 * The video an announcement's post is playing in the player. It is the feed's, nobody's film: like
 * the demo, it stays out of the watch history and the resume snapshot (`history.svelte.ts`).
 *
 * Scoped to the open that the post started, and switched when mpv has that file loaded, not when it
 * was asked for. The post marks its own attempt (`markAnnouncementSource`); the player's loader
 * says, on `file-loaded`, which attempt's file is now open (`noteLoaded`, `player/session.ts`). So:
 *
 * - an attempt that fails or is superseded before its file loads excludes nothing, and the same
 *   address opened as an ordinary link is an ordinary film;
 * - whatever plays while other opens are being prepared, however many, keeps what it had — an
 *   ordinary film stays recorded, an announcement stays excluded — until its replacement loads,
 *   and an outgoing announcement for the moment after while the player still reports it.
 */
import type { Attempt } from '../latest';

/// Every open a post started, with its address: one per attempt, so a second post opened while the
/// first is still loading does not take the first one's ownership away.
const ours = new WeakMap<Attempt, string>();
/// The loaded file, when it is the post's.
let loaded: string | null = null;
/// The announcement loaded before it, while the player still reports it.
let previous: string | null = null;
/// What the player last reported (`player.filePath`).
let reported: string | null = null;

export function markAnnouncementSource(url: string, run: Attempt) {
  ours.set(run, url);
}

/** mpv has `path` open, from the open `run` (null: a playlist step, nobody's open). */
export function noteLoaded(path: string, run: Attempt | null) {
  const mine = run !== null && ours.get(run) === path;
  // The same address loaded again is reported under the same path, so the outgoing copy cannot be
  // told from the incoming one: the incoming load decides.
  // An announcement the player still reports stays excluded, however many loads go past it before
  // the report moves.
  const outgoing = (p: string | null) => p !== null && p !== path && reported === p;
  previous = outgoing(loaded) ? loaded : outgoing(previous) ? previous : null;
  loaded = mine ? path : null;
}

/** What the player has open now (`player.filePath`), told on every change. */
export function notePlaying(path: string | null) {
  reported = path;
  if (previous !== null && path !== previous) previous = null;
}

export function isAnnouncementSource(path: string | null | undefined): boolean {
  return !!path && (path === loaded || path === previous);
}
