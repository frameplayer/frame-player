/**
 * A series' opening found by its sound, for an episode without chapters: the host compares its
 * first minutes with a neighbor's from the queue (`introFind`, src/intro.rs), and what they share
 * is offered by the skip button (`endscreen.svelte.ts`).
 *
 * Only whole files on disk: one still downloading reads zeros where it has holes, and a fingerprint
 * of zeros still matches something. Nothing leaves the machine.
 */

import { untrack } from 'svelte';

import { introFind } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';
import { latest } from './latest';
import { player } from './player.svelte';
import { neighbor, playlist } from './playlist.svelte';
import { isLocalFile, parseTorrentUrl } from './source';
import { torrent } from './torrent/state.svelte';

/// Started this long after a file opens, ms: some containers' chapters arrive after `file-loaded`,
/// and it keeps the decoding off the moment the picture starts.
const START_DELAY_MS = 4000;

export interface FoundIntro {
  path: string;
  start: number;
  end: number;
}

class Intro {
  found = $state<FoundIntro | null>(null);
  /// The file playing is all on disk. A boolean of its own, so the search starts again when a
  /// torrent completes and not on every poll of its figures.
  whole = $derived.by(() => {
    if (!parseTorrentUrl(player.filePath ?? '')) return true;
    const status = torrent.status;
    return !!status && status.file_size > 0 && status.file_done >= status.file_size;
  });
}

export const intro = new Intro();

export function introOf(path: string | null): FoundIntro | null {
  const found = intro.found;
  return found && path && found.path === path ? found : null;
}

/// The file a source's bytes are in, when every one of them is there. A torrent's is asked of the
/// live session: the offline answer (`torrentOfflineFile`) lets up to 1/64 of the file be missing,
/// too much for sound.
async function wholeOnDisk(path: string): Promise<string | null> {
  if (isLocalFile(path)) return path;
  const ref = parseTorrentUrl(path);
  if (!ref) return null;
  const file = await torrentLocalPath<{ path: string; complete: boolean } | null>(ref).catch(() => null);
  return file?.complete ? file.path : null;
}

const searches = latest();

async function search(path: string, candidates: string[]) {
  const run = searches.begin();
  const here = await wholeOnDisk(path);
  if (!here || run.stale) return;
  for (const candidate of candidates) {
    const there = await wholeOnDisk(candidate);
    if (run.stale) return;
    if (!there) continue;
    const span = await introFind({ path: here, neighbor: there }).catch(() => null);
    if (run.stale) return;
    if (span) {
      intro.found = { path, start: span.start, end: span.end };
      return;
    }
  }
}

/**
 * Look for the opening of each file that opens without chapters. A function, because a `$effect` at
 * a module's top level throws on import.
 */
export function initIntroDetect() {
  $effect(() => {
    const path = player.filePath;
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !intro.whole) return;
    // The next episode first, the previous one when this is the last. Read again when the queue
    // grows.
    void playlist.entries.length;
    void player.playlistPos;
    const candidates = untrack(() =>
      [neighbor(1), neighbor(-1)]
        .map((entry) => entry?.path)
        .filter((p): p is string => !!p && p !== path),
    );
    if (candidates.length === 0 || untrack(() => introOf(path))) return;
    const timer = setTimeout(() => void search(path, candidates), START_DELAY_MS);
    return () => {
      clearTimeout(timer);
      // A search already running is for a file or a queue that is no longer this one.
      searches.begin();
    };
  });
}
