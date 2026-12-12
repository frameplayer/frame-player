/**
 * The video an announcement's post is playing in the player. It is the feed's, nobody's film: like
 * the demo, it stays out of the watch history and the resume snapshot (`history.svelte.ts`).
 *
 * Scoped to that one playback, not to the address: once the player has shown it and moved on (to
 * another file or back to the start screen), or opened something else before it ever did, the mark
 * goes — the same address opened later as an ordinary link is an ordinary film again.
 */
let current: { url: string; seen: boolean } | null = null;

export function markAnnouncementSource(url: string) {
  current = { url, seen: false };
}

/** What the player has open now (`player.filePath`), told on every change. */
export function notePlaying(path: string | null) {
  if (!current) return;
  if (path === current.url) current.seen = true;
  else if (current.seen || path !== null) current = null;
}

export function isAnnouncementSource(path: string | null | undefined): boolean {
  return !!path && current?.url === path;
}
