// Files on disk: what arrived from the system, what lies beside the file opened, the bin.
import { call } from './calls';
import { signal } from './events';
import { mpv } from './native';
import { arrayBuffer } from './thumbs';

/**
 * Files that arrived while the player runs. macOS: the host adds them to its own list (Finder, Open
 * With and the Dock, through `on_open_urls`) and sends `open`. Windows: a second launch, which is
 * how Explorer opens a file, is handed to the running instance (`"singleInstance"`) and arrives as
 * Skathi's `appLaunch` `launch` event; its paths wait here. `connect.ts` feeds both in.
 */
const launched: string[] = [];
export const fileArrived = signal<void>();

/** A second launch handed to this one, with the files it names (already absolute and existing). */
export function fileLaunched(paths: readonly string[]): void {
  const files = paths.filter((p) => typeof p === 'string' && p.length > 0);
  if (!files.length) return;
  launched.push(...files);
  fileArrived.emit();
}

/**
 * The files the system handed the process ("Open with", the command line, and those that arrived
 * while running), once: the list is emptied.
 */
export function takePendingFiles(): Promise<string[]> {
  return call('files.takePending', () => [...mpv.takePendingFiles(), ...launched.splice(0)]);
}

/** Whether the command line asked for fullscreen (`-f`), once: the request is taken with the answer. */
export function takeFullscreenRequest(): Promise<boolean> {
  return call('files.takeFullscreenRequest', () => mpv.takeFullscreenRequest());
}

/**
 * Version 1's "the page listens now" for its file signal. Here nothing waits for it: a file that
 * arrives before the page listens is in the list `takePendingFiles` reads at start.
 */
export function openFileReady(): Promise<void> {
  return call('files.openFileReady', () => undefined);
}

/** A file arrived while running: the list is to be read again (`takePendingFiles`). */
export function onOpenFile(handler: () => void): () => void {
  return fileArrived.on(handler);
}

export function folderEntries(arg: { path: string }): Promise<string[]> {
  return call('files.folderEntries', () => mpv.folderEntries(String(arg.path ?? '')));
}

export function pathsExist(arg: { paths: string[] }): Promise<boolean[]> {
  return call('files.pathsExist', () => mpv.pathsExist(arg.paths ?? []));
}

/** The folders beside a file that hold its subtitles and its separate audio tracks. */
export function externalTrackDirs(arg: { path: string }): Promise<{ subs: string[]; audio: string[] }> {
  return call('files.externalTrackDirs', () => mpv.externalTrackDirs(String(arg.path ?? '')));
}

/** The title each container carries, in the order asked; `null` where it has none. */
export function containerTitles(arg: { paths: string[] }): Promise<(string | null)[]> {
  return call('files.containerTitles', () => mpv.containerTitles(arg.paths ?? []));
}

/**
 * The shape a local file's picture will have, read from its header before mpv opens it (`[w, h]`, the
 * display size after rotation); null for a link, a file with no picture, or one that cannot be read.
 */
export async function pictureShape(arg: { path: string }): Promise<{ w: number; h: number } | null> {
  const got = await call('files.pictureShape', () => mpv.pictureShape(String(arg.path ?? '')));
  return Array.isArray(got) && got[0] > 0 && got[1] > 0 ? { w: got[0], h: got[1] } : null;
}

/** To the Trash or the Recycle Bin. */
export function trashFile(arg: { path: string }): Promise<void> {
  return call('files.trash', () => mpv.trashFile(String(arg.path ?? '')));
}

/**
 * What the host must leave no trace of: the watch history's excluded folders, `all` with history
 * off, and the whitelist — the allowed folders (empty: none), whether links are kept under it, and
 * where torrents are downloaded to (null: not known). The decision is privacy.ts's, mirrored in
 * thumbs.rs.
 */
export function setPrivatePaths(arg: {
  paths: string[];
  all: boolean;
  allowed: string[];
  links: boolean;
  torrentRoot: string | null;
}): Promise<void> {
  return call('files.setPrivatePaths', () =>
    mpv.setPrivatePaths(arg.paths ?? [], !!arg.all, arg.allowed ?? [], !!arg.links, String(arg.torrentRoot ?? '')),
  );
}

export function thirdPartyNotices(): Promise<string> {
  return call('files.thirdPartyNotices', () => mpv.thirdPartyNotices());
}

/** How long each audio file runs, in seconds, in the order asked; `null` where it cannot be told. */
export function audioDurations(arg: { paths: string[] }): Promise<(number | null)[]> {
  return call('files.audioDurations', () => mpv.audioDurations(arg.paths ?? []));
}

/** `[disc, track]` of each audio file from its tags, in the order asked; `null` where they do not say. */
export function audioTrackNumbers(arg: { paths: string[] }): Promise<([number, number] | null)[]> {
  return call('files.audioTrackNumbers', () => mpv.audioTrackNumbers(arg.paths ?? []));
}

/** An audio file's cover (the picture inside it, or one beside it) as the file it was stored as; empty when it has none. */
export function coverArt(arg: { path: string }): Promise<ArrayBuffer> {
  return call('files.coverArt', () => mpv.coverArt(String(arg.path ?? '')).then(arrayBuffer));
}

/** A local file's hash and size, for watching together; refuses a private file and one under 128 KiB. */
export function releaseHash(arg: { path: string }): Promise<{ hash: string; size: number }> {
  return call('files.releaseHash', () => mpv.releaseHash(String(arg.path ?? '')));
}
