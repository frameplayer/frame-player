/**
 * "Show in Finder / Explorer" for whatever a source is. A torrent's source is a
 * loopback URL, but its bytes are a file in the torrent cache.
 */

import { revealItemInDir } from '$host/app';
import { torrentFolder, torrentLocalPath, torrentOfflineFile } from '$host/torrents';
import { isLocalFile, parseTorrentUrl } from './source';

interface LocalFile {
  path: string;
  complete: boolean;
}

export function canReveal(path: string | null): boolean {
  return !!path && (isLocalFile(path) || parseTorrentUrl(path) !== null);
}

/**
 * A torrent's file is asked of the live session first, which knows it while it is
 * still downloading; then of the cached metadata, which answers only for a
 * complete file; and when neither has it, the torrent's folder is shown.
 */
export async function revealSource(path: string): Promise<void> {
  if (isLocalFile(path)) return revealItemInDir(path);
  const ref = parseTorrentUrl(path);
  if (!ref) return;
  const file =
    (await torrentLocalPath<LocalFile | null>(ref).catch(() => null)) ??
    (await torrentOfflineFile<LocalFile | null>(ref).catch(() => null));
  if (file) return revealItemInDir(file.path);
  const folder = await torrentFolder({ infoHash: ref.infoHash }).catch(() => null);
  if (folder) return revealItemInDir(folder);
}
