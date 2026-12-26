/**
 * The two lookups a start-screen torrent row is built from. `torrentResume` reads the position store rather than
 * `history.recent`, which holds only the twelve newest entries: a torrent watched last week is out of that long
 * before its data is off the disk.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentDir: vi.fn(async () => null),
}));

import { torrentDir } from '$host/torrents';

import { history, refreshTorrentRoot } from './history.svelte';
import { setKnownTorrentRoot } from './privacy';
import {
  markWatched,
  rememberedTorrent,
  rememberTorrent,
  torrentPositions,
  torrentFileName,
  torrentResume,
  watchedFiles,
  type TorrentOnDisk,
} from './torrent.svelte';

/** The host answers where torrents go: the folder every decision judges by from then on. */
async function hostSays(root: string) {
  (torrentDir as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => [root, false]);
  await refreshTorrentRoot();
}

const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10';
const OTHER = 'ffffffffffffffffffffffffffffffffffffffff';

type Rec = { pos: number; dur: number; ts?: number; title?: string; src?: string };

function positions(map: Record<string, Rec>) {
  localStorage.setItem('frameplayer.positions', JSON.stringify(map));
}

// Typed, not cast: a cast would keep compiling after the shape changed.
const row = (hash: string | null): TorrentOnDisk => ({
  folder: hash ?? 'x',
  path: `/torrents/${hash ?? 'x'}`,
  size: 0,
  info_hash: hash,
  // Nothing here depends on it: a resume point is looked up by hash and index alone.
  name: null,
});

beforeEach(() => localStorage.clear());

describe('torrentResume', () => {
  it('returns the newest position in this torrent', () => {
    positions({
      [`torrent:${HASH}/1`]: { pos: 10, dur: 100, ts: 1000, title: 'Ep 1' },
      [`torrent:${HASH}/3`]: { pos: 20, dur: 200, ts: 3000, title: 'Ep 3' },
      [`torrent:${HASH}/2`]: { pos: 30, dur: 300, ts: 2000, title: 'Ep 2' },
    });
    expect(torrentResume(row(HASH))).toMatchObject({ index: 3, pos: 20, dur: 200, name: 'Ep 3' });
  });

  it('ignores other torrents and ordinary files', () => {
    positions({
      [`torrent:${OTHER}/9`]: { pos: 50, dur: 100, ts: 9000 },
      '/films/a.mkv': { pos: 50, dur: 100, ts: 9000 },
      [`torrent:${HASH}/1`]: { pos: 10, dur: 100, ts: 1 },
    });
    expect(torrentResume(row(HASH))?.index).toBe(1);
  });

  it('reads past the twelve newest entries', () => {
    // `history.recent` holds only those twelve.
    const map: Record<string, Rec> = {};
    for (let i = 0; i < 50; i++) map[`/films/${i}.mkv`] = { pos: 5, dur: 100, ts: 10_000 + i };
    map[`torrent:${HASH}/7`] = { pos: 60, dur: 1200, ts: 1 };
    positions(map);
    expect(torrentResume(row(HASH))?.index).toBe(7);
  });

  it('names the episode from its own file when no title was recorded', () => {
    positions({
      [`torrent:${HASH}/4`]: {
        pos: 1,
        dur: 2,
        ts: 1,
        src: `http://127.0.0.1:51413/t/${HASH}/4/The.Show.S01E04.mkv`,
      },
    });
    // `displayName` off the URL: percent-decoded, extension gone, dots to spaces.
    expect(torrentResume(row(HASH))?.name).toBe('The Show S01E04');
  });

  it('matches the hash case-insensitively', () => {
    // A folder from the older layout may be upper-case hex, and `torrentList` reports it as it found it.
    positions({ [`torrent:${HASH}/2`]: { pos: 1, dur: 2, ts: 1 } });
    expect(torrentResume(row(HASH.toUpperCase()))?.index).toBe(2);
    expect(torrentResume(row(HASH))?.index).toBe(2);
  });

  it('has nothing to say about a folder with no hash', () => {
    positions({ [`torrent:${HASH}/1`]: { pos: 1, dur: 2, ts: 1 } });
    expect(torrentResume(row(null))).toBeNull();
  });

  it('returns null rather than throwing on an empty or corrupt store', () => {
    expect(torrentResume(row(HASH))).toBeNull();
    localStorage.setItem('frameplayer.positions', 'not json');
    expect(torrentResume(row(HASH))).toBeNull();
  });
});

describe('torrentPositions', () => {
  it('indexes what the picker marks as started', () => {
    positions({
      [`torrent:${HASH}/0`]: { pos: 10, dur: 100, ts: 1 },
      [`torrent:${HASH}/5`]: { pos: 20, dur: 200, ts: 2 },
      [`torrent:${OTHER}/0`]: { pos: 99, dur: 100, ts: 3 },
    });
    expect(torrentPositions(HASH)).toEqual({
      0: { pos: 10, dur: 100 },
      5: { pos: 20, dur: 200 },
    });
  });

  it('takes the hash in either case', () => {
    positions({ [`torrent:${HASH}/1`]: { pos: 1, dur: 2, ts: 1 } });
    expect(torrentPositions(HASH.toUpperCase())).toEqual({ 1: { pos: 1, dur: 2 } });
  });

  it('shows what the privacy rules keep, and keeps the rest stored until the folder decides', async () => {
    positions({ [`torrent:${HASH}/1`]: { pos: 1, dur: 2, ts: 1 } });
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    try {
      setKnownTorrentRoot(null);
      expect(torrentPositions(HASH)).toEqual({});
      expect(torrentResume(row(HASH))).toBeNull();
      await hostSays('/Movies/torrents');
      expect(torrentPositions(HASH)).toEqual({ 1: { pos: 1, dur: 2 } });
      expect(torrentResume(row(HASH))?.index).toBe(1);
    } finally {
      history.prefs = { enabled: true, excluded: [] };
      setKnownTorrentRoot(null);
    }
  });

  it('is empty rather than absent when nothing was watched', () => {
    expect(torrentPositions(HASH)).toEqual({});
  });
});

/**
 * **A finished episode leaves no trace anywhere else**: `frameplayer.positions` *deletes* its entry past the
 * finished threshold. "Delete the ones I have seen" and the mark in the file picker read this list.
 */
describe('watched episodes', () => {
  const info = (files: string[]) => ({
    info_hash: HASH,
    name: 'Season',
    files: files.map((path, index) => ({ index, path, size: 1, url: `u/${index}` })),
    trackers: [],
  });

  beforeEach(() => {
    history.prefs.enabled = true;
  });

  it('remembers an episode watched to the end', () => {
    rememberTorrent(info(['ep1.mkv', 'ep2.mkv']), 'magnet:?xt=urn:btih:x');
    markWatched(HASH, 'ep1.mkv');
    expect(watchedFiles(HASH)).toEqual(new Set(['ep1.mkv']));
  });

  it('survives the torrent being opened again', () => {
    // `rememberTorrent` runs on *every* open: rebuilding the entry from scratch would silently forget every watched
    // episode.
    rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
    markWatched(HASH, 'ep1.mkv');
    rememberTorrent(info(['ep1.mkv', 'ep2.mkv']), 'magnet:?xt=urn:btih:x');
    expect(watchedFiles(HASH)).toEqual(new Set(['ep1.mkv']));
  });

  it('records nothing with history off', () => {
    rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
    history.prefs.enabled = false;
    markWatched(HASH, 'ep1.mkv');
    expect(watchedFiles(HASH)).toEqual(new Set());
  });

  it('records nothing under a whitelist whose folders the torrents folder is outside', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    await hostSays('/Cache/torrents');
    try {
      rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
      markWatched(HASH, 'ep1.mkv');
      expect(watchedFiles(HASH)).toEqual(new Set());
      expect(rememberedTorrent(HASH)).toBeNull();
      await hostSays('/Movies/torrents');
      rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
      expect(rememberedTorrent(HASH)).not.toBeNull();
    } finally {
      history.prefs = { enabled: true, excluded: [] };
      setKnownTorrentRoot(null);
    }
  });

  it('hides a remembered torrent and its watched marks while the rules do, and keeps them stored', async () => {
    rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
    markWatched(HASH, 'ep1.mkv');
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    try {
      setKnownTorrentRoot(null);
      expect(rememberedTorrent(HASH)).toBeNull();
      expect(watchedFiles(HASH)).toEqual(new Set());
      await hostSays('/Movies/torrents');
      expect(watchedFiles(HASH)).toEqual(new Set(['ep1.mkv']));
    } finally {
      history.prefs = { enabled: true, excluded: [] };
      setKnownTorrentRoot(null);
    }
  });

  it('names an episode from an older stream URL once another file plays', () => {
    // The history's finish arrives after the next file opened.
    const url = `http://127.0.0.1:51234/t/${HASH}/3/Show%20ep%203.mkv`;
    expect(torrentFileName(HASH, 3, url)).toBe('Show ep 3.mkv');
    expect(torrentFileName(HASH, 3, null)).toBe('');
    expect(torrentFileName(HASH, 4, url)).toBe('');
  });

  it('does not invent an entry for a torrent it has never seen', () => {
    // A half-entry would be a row with a name and no magnet: listed, and impossible to open.
    markWatched(OTHER, 'ep1.mkv');
    expect(watchedFiles(OTHER)).toEqual(new Set());
    expect(localStorage.getItem('frameplayer.torrents')).toBeNull();
  });

  it('does not record the same episode twice', () => {
    rememberTorrent(info(['ep1.mkv']), 'magnet:?xt=urn:btih:x');
    markWatched(HASH, 'ep1.mkv');
    markWatched(HASH, 'ep1.mkv');
    expect([...watchedFiles(HASH)]).toEqual(['ep1.mkv']);
  });
});
