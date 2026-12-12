/**
 * The video an announcement's post is playing in the player. It is the feed's, nobody's film: like
 * the demo, it stays out of the watch history and the resume snapshot (`history.svelte.ts`).
 *
 * Scoped to the open that the post started, not to the address. The post marks its own attempt
 * (`markAnnouncementSource`); the player's loader says which attempt reaches mpv with which file
 * (`noteLoadfile`, `player/session.ts`), and only then does the exclusion move to that file. So:
 *
 * - an attempt that fails or is superseded before it reaches mpv excludes nothing, and the same
 *   address opened as an ordinary link is an ordinary film;
 * - the video playing while the next one is being prepared stays excluded until it is replaced,
 *   and for the moment after the replacing `loadfile` while the player still reports it.
 */
import type { Attempt } from '../latest';

let ours: { url: string; run: Attempt } | null = null;
/// What the last `loadfile` handed to mpv, when that was the post's attempt.
let current: string | null = null;
/// What the one before it was, until the player stops reporting it.
let previous: string | null = null;

export function markAnnouncementSource(url: string, run: Attempt) {
  ours = { url, run };
}

/** The loader is about to hand `path` to mpv for the open `run`. */
export function noteLoadfile(path: string, run: Attempt) {
  // The same address handed over again is reported under the same path, so the outgoing copy
  // cannot be told from the incoming one: the incoming open decides.
  previous = current === path ? null : current;
  current = ours !== null && ours.run === run && ours.url === path ? path : null;
  if (ours?.run === run) ours = null;
}

/** What the player has open now (`player.filePath`), told on every change. */
export function notePlaying(path: string | null) {
  if (previous !== null && path !== previous) previous = null;
}

export function isAnnouncementSource(path: string | null | undefined): boolean {
  return !!path && (path === current || path === previous);
}
