import { torrentForget, torrentList } from '$host/torrents';

import { displayName } from '../format';
import { hiddenByRules, positionsLoad } from '../history.svelte';
import { player } from '../player.svelte';
import { magnetFor, parseTorrentUrl } from '../source';
import { type RememberedTorrent, forgetRememberedTorrent, rememberedTorrent } from './remembered';
import { torrent } from './state.svelte';

// ---- What is on disk -------------------------------------------------------

export interface TorrentOnDisk {
  folder: string;
  /// Absolute path to that folder. The root belongs to the host.
  path: string;
  info_hash: string | null;
  size: number;
  /// The torrent's own name, from the metadata cached beside its data (`cached_name` in
  /// torrent/dirs.rs).
  name: string | null;
}

/// One row of the start screen's torrent list: what the disk says, plus what was remembered.
export interface TorrentRow extends TorrentOnDisk {
  known: RememberedTorrent | null;
  /// What was remembered, else what the disk says; null for a folder that is only an info hash,
  /// which gets a fallback label.
  name: string | null;
  /// The magnet to reopen this row with, or null when it can only be measured and deleted. Without
  /// a remembered one it is built from the info hash: the metadata cached beside the data makes
  /// that open without a lookup, and opening it records it again.
  magnet: string | null;
}

export async function listTorrents(): Promise<TorrentRow[]> {
  const disk = await torrentList<TorrentOnDisk[]>().catch(() => [] as TorrentOnDisk[]);
  return disk.map((d) => {
    const known = d.info_hash ? rememberedTorrent(d.info_hash) : null;
    const name = known?.name ?? d.name ?? (d.info_hash ? null : d.folder);
    return {
      ...d,
      known,
      name,
      magnet: known?.magnet ?? (d.info_hash ? magnetFor(d.info_hash, name) : null),
    };
  });
}

/**
 * Is mpv streaming from this torrent right now? The one reason a row must refuse to be deleted. Not
 * asked of the session, which keeps a closed film's torrent paused, nor of `torrent.info`, which is
 * set by a resolve before anything plays. A function, not a field of the row, so it is re-read
 * whenever `filePath` changes.
 */
export function torrentIsPlaying(row: TorrentOnDisk): boolean {
  const ref = player.filePath ? parseTorrentUrl(player.filePath) : null;
  if (!ref || !row.info_hash) return false;
  // Lower-cased on both sides: a folder from the older layout may be upper-case hex.
  return ref.infoHash.toLowerCase() === row.info_hash.toLowerCase();
}

/**
 * Where the viewer left off inside this torrent: the newest position recorded against any of its
 * files. Read from the position store, not `history.recent`, which holds only the newest entries.
 */
export function torrentResume(
  row: TorrentOnDisk,
): { name: string; pos: number; dur: number; index: number } | null {
  if (!row.info_hash) return null;
  const prefix = `torrent:${row.info_hash.toLowerCase()}/`;
  let best: { name: string; pos: number; dur: number; index: number; ts: number } | null = null;
  for (const [id, rec] of Object.entries(positionsLoad())) {
    if (!id.toLowerCase().startsWith(prefix) || hiddenByRules(id)) continue;
    const ts = rec.ts ?? 0;
    if (best && ts <= best.ts) continue;
    best = {
      name: rec.title || displayName(rec.src ?? id),
      pos: rec.pos,
      dur: rec.dur,
      index: Number(id.slice(prefix.length)),
      ts,
    };
  }
  return best;
}

/// Which files of a torrent have a saved position, by index: what the picker marks. Like every
/// reader of the store, it shows only what the privacy rules keep: a position brought over by an
/// import before the torrents' folder was known waits in the store, unseen, until that folder
/// decides.
export function torrentPositions(
  infoHash: string,
): Record<number, { pos: number; dur: number }> {
  const prefix = `torrent:${infoHash.toLowerCase()}/`;
  const out: Record<number, { pos: number; dur: number }> = {};
  for (const [id, rec] of Object.entries(positionsLoad())) {
    if (!id.toLowerCase().startsWith(prefix) || hiddenByRules(id)) continue;
    out[Number(id.slice(prefix.length))] = { pos: rec.pos, dur: rec.dur };
  }
  return out;
}

/// How long a deletion may take before the player stops waiting on it. **A backstop against
/// "never", not a bound on the work**: a command that never answers (a panic inside it resolves
/// nothing) would leave `rowBusy` set and the row's buttons dead for the rest of the run.
const DELETE_DEADLINE_MS = 60_000;

/// What a deadline rejects with, so the caller can say *that*.
export const DELETE_STUCK = 'delete_stuck';

/// Stop waiting after `ms`. The work is **not** canceled: a command in flight cannot be recalled.
export function withDeadline<T>(work: Promise<T>, ms = DELETE_DEADLINE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(DELETE_STUCK), ms);
    }),
  ]);
}

/**
 * Delete a torrent completely: its data, and what is remembered of it. The caller removes the
 * history (positions and tracks, which only history.svelte.ts knows how to walk). Returns the bytes
 * freed, and **throws rather than answering zero**, so that a torrent that could not be deleted
 * does not report "Freed 0 B".
 */
export async function forgetTorrent(row: TorrentRow): Promise<number> {
  // **By path, not by name**: a bare name is ambiguous between download roots. The host validates
  // the path against the roots it knows.
  const freed = await withDeadline(torrentForget<number>({ path: row.path }));
  if (row.info_hash) {
    forgetRememberedTorrent(row.info_hash);
    if (torrent.info?.info_hash === row.info_hash) {
      torrent.info = null;
      torrent.status = null;
    }
  }
  return freed;
}
