import { call } from './calls';
import { signal } from './events';
import { mpv } from './native';
import { arrayBuffer } from './thumbs';

/**
 * Files that arrived while the player runs. macOS: the host keeps its own list and sends `open`. Windows: a
 * second launch handed to this instance (`"singleInstance"`); its paths wait here.
 */
const launched: string[] = [];
export const fileArrived = signal<void>();

/** Already absolute and existing. */
export function fileLaunched(paths: readonly string[]): void {
  const files = paths.filter((p) => typeof p === 'string' && p.length > 0);
  if (!files.length) return;
  launched.push(...files);
  fileArrived.emit();
}

/** "Open with", the command line, and those that arrived while running, once: the list is emptied. */
export function takePendingFiles(): Promise<string[]> {
  return call('files.takePending', () => [...mpv.takePendingFiles(), ...launched.splice(0)]);
}

/** `-f` on the command line, once. */
export function takeFullscreenRequest(): Promise<boolean> {
  return call('files.takeFullscreenRequest', () => mpv.takeFullscreenRequest());
}

/** Nothing waits for it: a file that arrives before the page listens is in the list `takePendingFiles` reads at start. */
export function openFileReady(): Promise<void> {
  return call('files.openFileReady', () => undefined);
}

export function onOpenFile(handler: () => void): () => void {
  return fileArrived.on(handler);
}

export function folderEntries(arg: { path: string }): Promise<string[]> {
  return call('files.folderEntries', () => mpv.folderEntries(String(arg.path ?? '')));
}

export function pathsExist(arg: { paths: string[] }): Promise<boolean[]> {
  return call('files.pathsExist', () => mpv.pathsExist(arg.paths ?? []));
}

export function externalTrackDirs(arg: { path: string }): Promise<{ subs: string[]; audio: string[] }> {
  return call('files.externalTrackDirs', () => mpv.externalTrackDirs(String(arg.path ?? '')));
}

/** The title each container carries, in the order asked; `null` where it has none. */
export function containerTitles(arg: { paths: string[] }): Promise<(string | null)[]> {
  return call('files.containerTitles', () => mpv.containerTitles(arg.paths ?? []));
}

/**
 * The shape a local file's picture will have, read from its header before mpv opens it (the display size
 * after rotation); null for a link, a file with no picture, or one that cannot be read.
 */
export async function pictureShape(arg: { path: string }): Promise<{ w: number; h: number } | null> {
  const got = await call('files.pictureShape', () => mpv.pictureShape(String(arg.path ?? '')));
  return Array.isArray(got) && got[0] > 0 && got[1] > 0 ? { w: got[0], h: got[1] } : null;
}

export function trashFile(arg: { path: string }): Promise<void> {
  return call('files.trash', () => mpv.trashFile(String(arg.path ?? '')));
}

/**
 * What the host must leave no trace of: the excluded folders, `all` with history off, and the whitelist: the
 * allowed folders (empty: none), whether links are kept under it, and where torrents are downloaded to (null:
 * not known). The decision is privacy.ts's, mirrored in thumbs.rs.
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

/** In seconds, in the order asked; `null` where it cannot be told. */
export function audioDurations(arg: { paths: string[] }): Promise<(number | null)[]> {
  return call('files.audioDurations', () => mpv.audioDurations(arg.paths ?? []));
}

/** `[disc, track]` from the tags, in the order asked; `null` where they do not say. */
export function audioTrackNumbers(arg: { paths: string[] }): Promise<([number, number] | null)[]> {
  return call('files.audioTrackNumbers', () => mpv.audioTrackNumbers(arg.paths ?? []));
}

/** The picture inside an audio file, or one beside it, as it was stored; empty when it has none. */
export function coverArt(arg: { path: string }): Promise<ArrayBuffer> {
  return call('files.coverArt', () => mpv.coverArt(String(arg.path ?? '')).then(arrayBuffer));
}

/** A local file's hash and size, for watching together; refuses a private file and one under 128 KiB. */
export function releaseHash(arg: { path: string }): Promise<{ hash: string; size: number }> {
  return call('files.releaseHash', () => mpv.releaseHash(String(arg.path ?? '')));
}
