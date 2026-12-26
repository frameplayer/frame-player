/**
 * The address of a film another member is sending, and which film it is. The host serves it on
 * loopback while it arrives (`src-skathi/share/src/watch.rs`):
 * `http://127.0.0.1:<port>/s/<secret>/<name>`. The secret is good for one share, so nothing may be
 * remembered under the address (`isPrivatePath`).
 */
import type { ContentRef } from './protocol';

export type SharedFile = Extract<ContentRef, { kind: 'file' }>;

const SHAPE = /^http:\/\/127\.0\.0\.1:\d+\/s\/[0-9a-f]{32}\//i;

export function isShareSource(path: string | null | undefined): boolean {
  return !!path && SHAPE.test(path);
}

const films = new Map<string, SharedFile>();

export function noteShareSource(url: string, film: SharedFile) {
  films.set(url, film);
}

/** The room's film behind such an address. Known after the share ended too: it may still be open. */
export function sharedFilm(path: string | null | undefined): SharedFile | null {
  return (path && films.get(path)) || null;
}
