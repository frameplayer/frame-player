/**
 * An entry of the queue that mpv cannot open: a torrent's file, by which torrent and which file.
 *
 * What a torrent's file is played from is an address on a server of this session, and the torrent may not be
 * in the session at all, so the queue holds `queued://torrent/<key>/<file>` in its place and the player opens it
 * when its turn comes (`queue-mix.svelte.ts`), as it does a plugin's episode (`plugins/sources.ts`). `<key>` is
 * the info hash, or a name of this session's own for a `.torrent` file nobody has read yet; `<file>` is the
 * file's index, or `all` for a torrent whose files are not known: one entry until it is opened.
 *
 * **A reference never carries the magnet.** mpv writes every address it is given into its log, and a magnet
 * may name a tracker with the viewer's own key in it. Where the torrent comes from is kept here, in memory.
 *
 * A leaf: `source.ts` and the queue both ask it.
 */

const REF = /^queued:\/\/torrent\/([0-9a-z]+)\/(\d+|all)$/i;

export interface QueuedTorrent {
  /** The info hash, or a session name (`f1`) for a `.torrent` not read yet. */
  key: string;
  /** The file in it; null for the whole torrent. */
  file: number | null;
}

export function queuedRef(key: string, file: number | null): string {
  return `queued://torrent/${key.toLowerCase()}/${file ?? 'all'}`;
}

export function parseQueuedRef(path: string | null | undefined): QueuedTorrent | null {
  const m = path ? REF.exec(path) : null;
  return m ? { key: m[1].toLowerCase(), file: m[2].toLowerCase() === 'all' ? null : Number(m[2]) } : null;
}

export function isQueuedRef(path: string | null | undefined): boolean {
  return parseQueuedRef(path) !== null;
}

export const isInfoHash = (key: string): boolean => /^[0-9a-f]{40}$/i.test(key);

/** The info hash a magnet names in hex, lower case; null for one that does not. */
export function hashOfMagnet(magnet: string): string | null {
  return /[?&]xt=urn:btih:([0-9a-f]{40})(?:&|$)/i.exec(magnet)?.[1].toLowerCase() ?? null;
}

/** The name a magnet carries, which whoever made it chose. */
export function nameOfMagnet(magnet: string): string | null {
  const raw = /[?&]dn=([^&]*)/i.exec(magnet)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).trim() || null;
  } catch {
    return null;
  }
}

// ---- What stands behind a reference, in this session ----

/** Where each torrent comes from: a magnet, or the path or link of a `.torrent`. */
const sources = new Map<string, string>();
const titles = new Map<string, string>();
let unread = 0;

/** The key a torrent source is queued under: its hash, or a name of this session's for one not read yet. */
export function keyOfTorrent(source: string): string {
  const src = source.trim();
  const hash = hashOfMagnet(src);
  const known = hash ?? [...sources].find(([, s]) => s === src)?.[0];
  const key = known ?? `f${++unread}`;
  noteTorrentSource(key, src);
  return key;
}

/** A magnet that names no tracker: a swarm behind trackers alone is not found by it. */
const isBare = (source: string) => /^magnet:/i.test(source) && !/[?&]tr(\.\d+)?=[^&]/i.test(source);

/**
 * Where the torrent `key` is opened from. The first one said stays, unless it names no tracker and this one does.
 * One or the other as it was given, never the trackers of both: a tracker's address may carry a viewer's own key.
 */
export function noteTorrentSource(key: string, source: string): void {
  const had = sources.get(key.toLowerCase());
  if (had === undefined || (isBare(had) && !isBare(source))) sources.set(key.toLowerCase(), source);
}

export function torrentSourceOf(key: string): string | null {
  return sources.get(key.toLowerCase()) ?? null;
}

export function noteQueuedName(ref: string, title: string): void {
  titles.set(ref, title);
}

export function queuedNameOf(ref: string): string | null {
  return isQueuedRef(ref) ? (titles.get(ref) ?? null) : null;
}

/** What each torrent queued whole became when it was opened, by the key it was queued under and by its hash. */
const wholes = new Map<string, { hash: string; files: readonly number[] }>();

export function noteWhole(key: string, hash: string, files: readonly number[]): void {
  for (const k of [key, hash]) wholes.set(k.toLowerCase(), { hash: hash.toLowerCase(), files });
}

export function wholeOf(key: string): { hash: string; files: readonly number[] } | null {
  return wholes.get(key.toLowerCase()) ?? null;
}

// ---- Opening one: `queue-mix.svelte.ts` does it, which imports the queue ----

/** 1 or -1: the way the queue was going; null: this very entry was picked. */
export type QueueStep = 1 | -1 | null;
export interface QueuePlace {
  index: number;
  path: string;
}
type Opener = (entry: QueuePlace, step: QueueStep) => Promise<boolean>;
let opener: Opener | null = null;
let taken: () => void = () => {};
let picks: (path: string) => void = () => {};

/**
 * `overtaken`: called when mpv is told to go to an entry it holds, which is newer than any open still preparing.
 * `picked`: when it is about to be told, of an entry the viewer picked.
 */
export function setQueueOpener(open: Opener, overtaken: () => void, picked: (path: string) => void): void {
  opener = open;
  taken = overtaken;
  picks = picked;
}

export function entryPicked(path: string): void {
  picks(path);
}

export function preparationOvertaken(): void {
  taken();
}

/** Opens the entry and puts the queue around it again. False: nothing was opened (it was said on screen), or something newer was. */
export function openQueued(entry: QueuePlace, step: QueueStep): Promise<boolean> {
  return opener ? opener(entry, step) : Promise.resolve(false);
}
