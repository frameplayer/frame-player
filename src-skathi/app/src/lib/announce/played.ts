/**
 * The video an announcement's post is playing in the player: like the demo, it stays out of the watch history
 * and the resume snapshot (`history.svelte.ts`).
 *
 * Scoped to the open the post started (`markAnnouncementSource`), and switched when mpv has that file loaded
 * (`noteLoaded`, `player/session.ts`), not when it was asked for:
 * - an attempt that fails or is superseded before it is handed to mpv excludes nothing, and the same address
 * opened later as an ordinary link is an ordinary film;
 * - from the moment the file is handed to mpv (`noteSubmitted`) its address is left out;
 * - what plays while other opens are prepared keeps what it had until its replacement loads, and an outgoing
 * announcement for as long as the player still reports it.
 */
import type { Attempt } from '../latest';

/// One per attempt, so a second post opened while the first is loading does not take the first one's ownership
/// away.
const ours = new WeakMap<Attempt, string>();
/// When it is the post's.
let loaded: string | null = null;
/// The announcement loaded before it, while the player still reports it.
let previous: string | null = null;
/// What the player last reported (`player.filePath`).
let reported: string | null = null;

export function markAnnouncementSource(url: string, run: Attempt) {
  ours.set(run, url);
}

/// Addresses whose newest submitted load is a post's, until that load is attributed: mpv's property events
/// (the title, the path) reach the page before `file-loaded` is matched, and must already leave them out.
const submitted = new Set<string>();

export function noteSubmitted(path: string, run: Attempt) {
  if (ours.get(run) === path) submitted.add(path);
  else submitted.delete(path);
}

/** mpv has `path` open, from the open `run` (null: a playlist step, nobody's open). */
export function noteLoaded(path: string, run: Attempt | null) {
  const mine = run !== null && ours.get(run) === path;
  submitted.delete(path);
  // The same address loaded again is reported under the same path: the incoming load decides. An announcement
  // the player still reports stays excluded, however many loads go past it meanwhile.
  const outgoing = (p: string | null) => p !== null && p !== path && reported === p;
  previous = outgoing(loaded) ? loaded : outgoing(previous) ? previous : null;
  loaded = mine ? path : null;
}

/** Told on every change. */
export function notePlaying(path: string | null) {
  reported = path;
  if (previous !== null && path !== previous) previous = null;
}

export function isAnnouncementSource(path: string | null | undefined): boolean {
  return !!path && (path === loaded || path === previous || submitted.has(path));
}
