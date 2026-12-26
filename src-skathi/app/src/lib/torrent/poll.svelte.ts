/**
 * Following whatever the player is playing: the status and buffer-map polls,
 * the finished-episode mark, and the one-ahead prefetch they trigger.
 */

import { isDemoSource } from '../demo.svelte';
import { torrentBuffered, torrentPrefetch, torrentStatus } from '$host/torrents';

import { finishedAt, onFinished } from '../history.svelte';
import { latest } from '../latest';
import { player } from '../player.svelte';
import { parseTorrentUrl } from '../source';
import { torrentVideos } from './files';
import { markWatched, torrentFileName } from './remembered';
import { keepTorrents } from './session';
import { type TorrentStatus, torrent } from './state.svelte';

/// How often the status is re-read while a torrent is playing: a slower tick reads as frozen.
const POLL_MS = 1000;

/// How often the map of what is on disk is read.
const BUFFER_POLL_MS = 2000;

/// What has already been asked for, so the poll does not send it every tick. Cleared whenever mpv's
/// file changes: leaving a torrent pauses it, prefetch included (`reconcile` in
/// torrent/session.rs), and returning has to ask again.
const prefetched = new Set<string>();

// A finish the history heard between two polls. `markWatched` keeps one entry per name, so hearing
// it twice is harmless.
onFinished((path) => {
  const ref = parseTorrentUrl(path);
  if (ref) markWatched(ref.infoHash, torrentFileName(ref.infoHash, ref.index, path));
});

/**
 * Get the next episode ready while the current one plays: **one ahead, and only once the current
 * file is complete**. Further would fill the disk with what may never be watched, earlier would
 * take bandwidth from the screen. "Next" is the torrent's own order, not mpv's playlist, which may
 * hold anything.
 */
async function prefetchNext(infoHash: string, index: number) {
  const info = torrent.info;
  if (!info || info.info_hash !== infoHash) return;
  const videos = torrentVideos(info);
  const at = videos.findIndex((f) => f.index === index);
  const next = at >= 0 ? videos[at + 1] : undefined;
  if (!next) return;

  const key = `${infoHash}/${next.index}`;
  if (prefetched.has(key)) return;
  prefetched.add(key);
  await torrentPrefetch({ infoHash, index: next.index }).catch(() => {
    // Let a failure be retried on a later tick rather than sticking for good.
    prefetched.delete(key);
  });
}

let timer: ReturnType<typeof setInterval> | undefined;
let bufferTimer: ReturnType<typeof setInterval> | undefined;

/// Which run of the effect below owns the readout. **A poll in flight outlives the file it asked
/// about**: clearing the interval does not stop it, and its answer would leave the readout on the
/// start screen for good.
const polls = latest();

/**
 * Follow whatever the player is playing, by `path`: the next episode is a playlist transition this
 * module hears of in no other way.
 *
 * `onFileComplete` is called on every poll while the file being watched is fully on disk, so
 * whatever it starts has to be idempotent. A callback, because importing the thumbnail service here
 * is a cycle (`thumbs` asks this folder for `positionBuffered`).
 */
export function trackTorrentPlayback(
  onFileComplete: () => void = () => {},
  held: () => readonly (string | null | undefined)[] = () => [],
) {
  // What the page has open keeps the host's torrent session up (`keepTorrents`): the torrent mpv
  // plays, and what the page hands in (`held`: the picker's, a load under way).
  $effect(() => {
    const wanted = new Set<string>();
    const playing = player.filePath ? parseTorrentUrl(player.filePath) : null;
    if (playing) wanted.add(playing.infoHash);
    for (const hash of held()) if (hash) wanted.add(hash);
    keepTorrents(wanted, playing);
  });

  $effect(() => {
    const ref = player.filePath ? parseTorrentUrl(player.filePath) : null;
    const run = polls.begin();
    prefetched.clear();
    clearInterval(timer);
    timer = undefined;

    if (!ref) {
      torrent.status = null;
      // A demo draws a band of its own (onboarding.svelte.ts).
      if (!isDemoSource(player.filePath)) torrent.buffered = [];
      torrent.peerlessSince = 0;
      return;
    }

    const read = async () => {
      try {
        const status = await torrentStatus<TorrentStatus>({
          infoHash: ref.infoHash,
          index: ref.index,
        });
        if (run.stale) return;
        torrent.status = status;
        // Only a *live* torrent with nobody in its swarm is evidence: while `initializing` librqbit
        // hashes what is on disk, and has no peers.
        if (status.state !== 'live' || status.peers > 0) torrent.peerlessSince = 0;
        else if (!torrent.peerlessSince) torrent.peerlessSince = Date.now();
        // Recorded here because the position store must not know what a torrent is.
        if (player.filePath && finishedAt(player.filePath, player.timePos, player.duration)) {
          markWatched(ref.infoHash, torrentFileName(ref.infoHash, ref.index));
        }
        // The file is fully here, so getting the next one ready costs it nothing.
        if (status.file_size > 0 && status.file_done >= status.file_size) {
          void prefetchNext(ref.infoHash, ref.index);
          // Announced from here because completion happens *during* playback, long after the `path`
          // and `duration` events.
          onFileComplete();
        }
      } catch {
        if (!run.stale) torrent.status = null;
      }
    };
    const readBuffered = async () => {
      try {
        const bands = await torrentBuffered<[number, number][]>({
          infoHash: ref.infoHash,
          index: ref.index,
        });
        if (!run.stale) torrent.buffered = bands;
      } catch {
        if (!run.stale) torrent.buffered = [];
      }
    };

    void read();
    void readBuffered();
    timer = setInterval(read, POLL_MS);
    bufferTimer = setInterval(readBuffered, BUFFER_POLL_MS);

    return () => {
      clearInterval(timer);
      clearInterval(bufferTimer);
      timer = undefined;
      bufferTimer = undefined;
    };
  });
}
