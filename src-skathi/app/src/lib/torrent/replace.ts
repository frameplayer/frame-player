import { torrentRelocate } from '$host/torrents';

import { baseName, displayName } from '../format';
import { history, loadRecent, positionsLoad } from '../history.svelte';
import { torrentId } from '../source';
import { torrentVideos } from './files';
import {
  type RememberedTorrent,
  expectFeed,
  expectedFeeds,
  forgetRememberedTorrent,
  readStore,
  rememberTorrent,
} from './remembered';
import { addTorrent } from './session';
import { type TorrentInfo, torrent } from './state.svelte';

// ---- Replacing a torrent with its re-upload ---------------------------------

/**
 * Does this name look like the same release as that one? For a season re-uploaded as "1-10 из 10"
 * after "1-9 из 9": the words of the shorter name are looked for in the longer, so a number that
 * moved or changed does not matter.
 */
export function looksLikeSameRelease(a: string, b: string): boolean {
  const tokens = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 1),
    );
  const x = tokens(a);
  const y = tokens(b);
  if (x.size < 3 || y.size < 3) return false;
  const [small, large] = x.size <= y.size ? [x, y] : [y, x];
  let shared = 0;
  for (const w of small) if (large.has(w)) shared++;
  return shared / small.size >= 0.6;
}

/** A remembered torrent the given magnet looks like a newer release of. */
export function findSupersededTorrent(magnet: string): RememberedTorrent | null {
  const name = displayName(magnet);
  const hash = /xt=urn:btih:([0-9a-f]{40})/i.exec(magnet)?.[1]?.toLowerCase();
  for (const known of Object.values(readStore())) {
    // The same torrent is not an update of itself.
    if (!known.name || known.infoHash === hash) continue;
    if (looksLikeSameRelease(name, known.name) || looksLikeSameRelease(name, known.magnet)) {
      return known;
    }
  }
  return null;
}

/**
 * Hand an old torrent's data and history over to the re-upload that replaces it.
 *
 * The folder is renamed to the new info hash before the torrent is added, so librqbit verifies the
 * episodes already there and fetches only what is new. The watch positions are re-keyed by **file
 * name**, taken from the URL each record stores: one inserted episode renumbers every index after
 * it.
 */
export async function updateTorrent(
  old: RememberedTorrent,
  magnet: string,
): Promise<{ info: TorrentInfo; matched: number; added: number }> {
  const newHash = /xt=urn:btih:([0-9a-f]{40})/i.exec(magnet)?.[1]?.toLowerCase();
  if (!newHash) throw new Error('no_hash');
  if (newHash === old.infoHash) throw new Error('same_torrent');

  // Before the add, or the new torrent creates an empty folder of its own. A failure is not fatal,
  // the update only downloads everything again, but the old folder stays with its magnet forgotten
  // below: a nameless row, which the log has to explain.
  await torrentRelocate({ oldHash: old.infoHash, newHash }).catch((e) =>
    console.warn('[torrent] handing the old data over failed:', e),
  );

  // The feed goes with the season, unless whoever resolved a feed item has already said which one.
  if (old.feed && !expectedFeeds.has(newHash)) expectFeed(newHash, old.feed);

  // Plays nothing, so it does not wait for mpv: the data has been handed over, and a player that
  // cannot start must not leave the records on the old hash.
  const info = await addTorrent(magnet, { player: false });
  const moved = migratePositions(old.infoHash, info);
  delete torrent.feedUpdates[old.infoHash];
  forgetRememberedTorrent(old.infoHash);
  rememberTorrent(info, magnet);
  return { info, matched: moved, added: torrentVideos(info).length - moved };
}

/// Re-key every watch position from the old torrent onto the new one, by file name. Returns how
/// many were carried over.
function migratePositions(oldHash: string, info: TorrentInfo): number {
  if (!history.prefs.enabled) return 0;
  const prefix = `torrent:${oldHash.toLowerCase()}/`;
  // A name two files share (`season1/01.mkv`, `season2/01.mkv`) says neither: a record carries the
  // name alone, so it is dropped rather than moved onto the wrong file.
  const byName = new Map<string, (typeof info.files)[number] | null>();
  for (const f of info.files) {
    const name = baseName(f.path).toLowerCase();
    byName.set(name, byName.has(name) ? null : f);
  }
  const rekey = (map: Record<string, { src?: string; ts?: number }>): number => {
    let moved = 0;
    for (const [id, rec] of Object.entries(map)) {
      if (!id.toLowerCase().startsWith(prefix)) continue;
      delete map[id];
      const name = rec.src ? decodeURIComponent(rec.src.split('/').pop() ?? '') : '';
      const file = byName.get(name.toLowerCase());
      if (!file) continue;
      const to = torrentId(info.info_hash, file.index);
      // The new torrent may have been played already: the later record of the two stands.
      const own = map[to];
      if (!own || (own.ts ?? 0) < (rec.ts ?? 0)) map[to] = { ...rec, src: file.url };
      moved++;
    }
    return moved;
  };
  let moved = 0;
  try {
    const positions = positionsLoad();
    moved = rekey(positions);
    localStorage.setItem('frameplayer.positions', JSON.stringify(positions));
  } catch {
    // A failed migration costs the history, not the data.
  }
  // "Recently watched" and the next file offered are filed the same way.
  for (const key of ['frameplayer.seen', 'frameplayer.upnext']) {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const map = raw as Record<string, { src?: string }>;
      // Every record of the old torrent goes, moved or not: none can be opened any more.
      rekey(map);
      // A next file the new torrent has already started or finished is offered no more. "Recently
      // watched" is moved first, so its `done` marks are there to read.
      if (key === 'frameplayer.upnext') {
        const seen = JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}') as Record<string, { done?: boolean }>;
        const started = positionsLoad();
        for (const id of Object.keys(map)) if (seen[id]?.done || id in started) delete map[id];
      }
      localStorage.setItem(key, JSON.stringify(map));
    } catch {
      // as above
    }
  }
  // The cards on the start screen still hold the old torrent's ids.
  void loadRecent();
  return moved;
}
