/**
 * What the player knows about the torrent feeding it: the host's shapes, the one reactive object
 * every surface reads (`torrent`), and whether a position is on disk (`positionBuffered`).
 * Everything else under `torrent/` writes into it, so it imports none of them.
 */

import type { FeedItem } from '../feed';

export interface TorrentFile {
  index: number;
  /// Path inside the torrent, `/`-separated.
  path: string;
  size: number;
  /// What to hand `loadfile`.
  url: string;
}

export interface TorrentInfo {
  info_hash: string;
  name: string | null;
  files: TorrentFile[];
  /// The trackers the torrent itself names, capped by the host (`trackers_of`). Only for building a
  /// magnet for somebody else to open (`magnetFor`).
  trackers: string[];
  /// The folder this add created, when the host is sure it did (it was not on disk and every
  /// download root could be searched). The catalog's Tracks look removes a release only by this
  /// path.
  created?: string | null;
}

export interface TorrentStatus {
  state: 'initializing' | 'live' | 'paused' | 'error' | 'gone';
  error: string | null;
  peers: number;
  peers_seen: number;
  down_bps: number;
  up_bps: number;
  file_done: number;
  file_size: number;
  total_done: number;
  total_size: number;
}

export interface PortStatus {
  /// `off` | `no_session` | `mapped` | `unmapped` | `no_router` | `no_port`
  state: string;
  port: number;
  detail: string | null;
}

class TorrentState {
  /// Stretches of the playing file that are on disk, as fractions 0..1. Merged, sorted,
  /// non-overlapping.
  buffered = $state<[number, number][]>([]);
  /// The torrent feeding the player, if any. Kept after the file is chosen: the file picker, the
  /// queue and the info panel read it.
  info = $state<TorrentInfo | null>(null);
  /// Live figures for the file being played. Null when nothing is polling.
  status = $state<TorrentStatus | null>(null);
  /// Since when the swarm has had nobody in it, or 0. No peers is ordinary for the first seconds
  /// and a diagnosis after half a minute.
  peerlessSince = $state(0);
  /// A magnet is being resolved into a file list: often ten seconds, up to `RESOLVE_TIMEOUT` (90 s)
  /// and, after a cached add that timed out, a second one.
  resolving = $state(false);
  /// When that resolve started, so the wait, which has no percentage to report, can show a clock.
  resolvingSince = $state(0);

  /// The resolve under way is an open of the viewer's, which they can call off (`cancelOpening`):
  /// not a room's film nor a torrent's replacement.
  resolvingOpen = $state(false);
  /// What the router last said about the forwarded port. Read only by the settings row
  /// (`refreshPortStatus`).
  portStatus = $state<PortStatus | null>(null);
  portChecking = $state(false);
  /// A newer upload found in the feed a torrent came from, by the info hash of the torrent it would
  /// replace. For the run only: a stored one would outlive being true.
  feedUpdates = $state<Record<string, FeedItem>>({});
}

export const torrent = new TorrentState();

/**
 * Is this position of the playing file on disk? One outside a buffered range would read zeros out
 * of the sparse file and decode to a silent black frame. The map is of *bytes*, so with a variable
 * bitrate the time is an estimate; the margin keeps away from the edges, where a GOP may also start
 * before the range does.
 */
const BUFFER_MARGIN = 0.004;

export function positionBuffered(fraction: number): boolean {
  return torrent.buffered.some(
    ([a, b]) => fraction >= a + BUFFER_MARGIN && fraction <= b - BUFFER_MARGIN,
  );
}

/// Everything from one fraction to the other, with no hole between them.
export function spanBuffered(from: number, to: number): boolean {
  return torrent.buffered.some(([a, b]) => from >= a + BUFFER_MARGIN && to <= b - BUFFER_MARGIN);
}
