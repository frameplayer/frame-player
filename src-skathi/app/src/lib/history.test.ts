/**
 * The watch history, and the privacy rules around it.
 *
 * These are the tests with the highest cost of being wrong and the lowest chance
 * of being noticed. A privacy leak here is invisible by construction: the start
 * screen looks clean while the disk is not, and nobody finds out until they
 * remove a folder from the exclusion list and everything they thought was never
 * recorded comes back. There are five enforcement points in the app and this
 * module owns the predicate all of them ask.
 *
 * The path matching is mirrored in Rust (`path_under`), so the boundary cases
 * here are also the contract that copy has to keep.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The purge paths talk to Rust (thumbnails on disk) and to the folder picker.
// Neither is what is under test here — what is, is that every store keyed by a
// video is emptied — so both are stubbed at the module boundary rather than
// worked around inside the test.
vi.mock('$host/dialogs', () => ({ open: vi.fn(async () => '/Private') }));
vi.mock('$host/thumbs', async (orig) => ({
  ...(await orig<typeof import('$host/thumbs')>()),
  forgetThumbsUnder: vi.fn(async () => 0),
  forgetPrivateThumbs: vi.fn(async () => 0),
  posterSaved: vi.fn(async () => {
    throw new Error('no saved poster');
  }),
  purgeLinkPosters: vi.fn(async () => {}),
  clearThumbCache: vi.fn(async () => {}),
  forgetPoster: vi.fn(async () => {}),
  posterFrame: vi.fn(async () => {
    throw new Error('no frame');
  }),
  posterFrameWide: vi.fn(async () => {
    throw new Error('no frame');
  }),
}));
vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentDir: vi.fn(async () => ['/Default/torrents', true]),
}));
vi.mock('$host/files', async (orig) => ({
  ...(await orig<typeof import('$host/files')>()),
  pathsExist: vi.fn(async (args: { paths: string[] }) => args.paths.map(() => false)),
}));

import { open } from '$host/dialogs';
import { torrentDir } from '$host/torrents';
import { pathsExist } from '$host/files';
import {
  clearThumbCache,
  forgetPoster,
  forgetPrivateThumbs,
  forgetThumbsUnder,
  posterFrame,
  posterFrameWide,
  posterSaved,
} from '$host/thumbs';

const existing = pathsExist as unknown as ReturnType<typeof vi.fn>;
const thumbsForgotten = forgetThumbsUnder as unknown as ReturnType<typeof vi.fn>;
const savedPoster = posterSaved as unknown as ReturnType<typeof vi.fn>;
const thumbCacheCleared = clearThumbCache as unknown as ReturnType<typeof vi.fn>;
const framePoster = posterFrame as unknown as ReturnType<typeof vi.fn>;
const wideFramePoster = posterFrameWide as unknown as ReturnType<typeof vi.fn>;
const posterForgotten = forgetPoster as unknown as ReturnType<typeof vi.fn>;
const privateThumbsForgotten = forgetPrivateThumbs as unknown as ReturnType<typeof vi.fn>;

import {
  adoptGuestHistoryRules,
  keepsGuestEntry,
  loadHistoryPrefs,
  refreshTorrentRoot,
  screenGuestValue,
  addAllowedFolder,
  addExcludedFolder,
  addHomeFolder,
  clearHistory,
  clearRecent,
  downloadedSubIdentity,
  forgetDownloadedSub,
  forgetRecent,
  forgetRecents,
  forgetUndo,
  history,
  isPrivatePath,
  loadRecent,
  purgeTorrentHistory,
  persistPosition,
  recentLinks,
  rememberLink,
  removeAllowedFolder,
  removeHomeFolder,
  posterRenewed,
  positionsLoad,
  rememberDownloadedSub,
  rememberTitle,
  relocateRecent,
  rememberTrack,
  rememberShape,
  rememberedShape,
  rememberUpNext,
  setPinned,
  setSeenLimit,
  titleFor,
  toggleAllowLinks,
  toggleHistory,
  toggleLinkPosters,
  trackWishFor,
  undoForget,
  wantPosters,
} from './history.svelte';
import { home, setHomeFolders, shownOnHome } from './home.svelte';
import { seenCards } from './recents';
import { knownTorrentRoot, setKnownTorrentRoot } from './privacy';

const POSITIONS = 'frameplayer.positions';

beforeEach(() => {
  localStorage.clear();
  history.prefs = { enabled: true, excluded: [] };
});

describe('a downloaded subtitle', () => {
  it('is recorded with its hash, which is what deleting it is checked against', () => {
    rememberDownloadedSub('/films/a.en.srt', 'aa');
    rememberDownloadedSub('/films/b.en.srt', 'bb');
    expect(downloadedSubIdentity('/films/a.en.srt')).toBe('aa');
    expect(downloadedSubIdentity('/films/c.en.srt')).toBeNull();
    forgetDownloadedSub('/films/a.en.srt');
    expect(downloadedSubIdentity('/films/a.en.srt')).toBeNull();
    expect(downloadedSubIdentity('/films/b.en.srt')).toBe('bb');
  });

  it('is not recorded under an excluded folder, and a bare list of paths has no hash', () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    rememberDownloadedSub('/private/a.en.srt', 'aa');
    expect(downloadedSubIdentity('/private/a.en.srt')).toBeNull();
    localStorage.setItem('frameplayer.subs', JSON.stringify(['/films/old.en.srt']));
    expect(downloadedSubIdentity('/films/old.en.srt')).toBeNull();
    rememberDownloadedSub('/films/new.en.srt', 'nn');
    expect(JSON.parse(localStorage.getItem('frameplayer.subs')!)).toEqual({ '/films/new.en.srt': 'nn', '/films/old.en.srt': null });
  });
});

describe('isPrivatePath', () => {
  it('matches on a path component boundary, not on a prefix', () => {
    // The bug this exists to prevent: excluding /Movies must not silently
    // exclude /Movies2, which is a different folder with a similar name.
    history.prefs = { enabled: true, excluded: ['/Movies'] };
    expect(isPrivatePath('/Movies/a.mkv')).toBe(true);
    expect(isPrivatePath('/Movies')).toBe(true);
    expect(isPrivatePath('/Movies2/a.mkv')).toBe(false);
    expect(isPrivatePath('/MoviesArchive/a.mkv')).toBe(false);
  });

  it('is case-insensitive and accepts either separator', () => {
    // The two sides come from different places: a stored record, a directory
    // read in Rust, or mpv's `path` — and on Windows they disagree about both.
    history.prefs = { enabled: true, excluded: ['E:\\Films'] };
    expect(isPrivatePath('e:\\films\\a.mkv')).toBe(true);
    expect(isPrivatePath('E:/Films/a.mkv')).toBe(true);
    expect(isPrivatePath('E:\\Films2\\a.mkv')).toBe(false);
  });

  it('ignores a trailing separator on the root', () => {
    history.prefs = { enabled: true, excluded: ['/Movies/'] };
    expect(isPrivatePath('/Movies/a.mkv')).toBe(true);
  });

  it('treats an empty root as matching nothing', () => {
    // "History off" is a separate flag and **not** a synthetic `/` root: roots
    // are trimmed of trailing separators, so `/` collapses to `''`, and if that
    // matched everything the two controls would be impossible to tell apart.
    history.prefs = { enabled: true, excluded: ['/'] };
    expect(isPrivatePath('/Movies/a.mkv')).toBe(false);
  });

  it('makes everything private when history is off', () => {
    history.prefs = { enabled: false, excluded: [] };
    expect(isPrivatePath('/anywhere/a.mkv')).toBe(true);
    expect(isPrivatePath('https://x.test/v')).toBe(true);
  });
});

/**
 * Issue #66: a whole drive excluded (`X:\\`, as the folder picker returns it)
 * and files from it still turning up. Every spelling of a file on that drive
 * the player can be handed has to be refused, and whatever was recorded before
 * the drive was excluded has to go and stay gone.
 */
describe('a drive excluded whole', () => {
  it('covers every spelling of a file on it, and nothing on another drive', () => {
    history.prefs = { enabled: true, excluded: ['X:\\'] };
    for (const path of [
      'X:\\Shows\\ep 1.mkv',
      'x:/Shows/ep 1.mkv',
      'X:\\Shows/ep 1.mkv',
      '\\\\?\\X:\\Shows\\ep 1.mkv',
      'file:///X:/Shows/ep%201.mkv',
    ]) {
      expect(isPrivatePath(path), path).toBe(true);
      persistPosition(path, 600, 3600);
    }
    expect(positionsLoad()).toEqual({});
    expect(isPrivatePath('C:\\Shows\\ep 1.mkv')).toBe(false);
  });

  it('takes what was recorded before it was excluded, and keeps it out', async () => {
    persistPosition('X:\\Shows\\ep 1.mkv', 600, 3600);
    persistPosition('C:\\Films\\a.mkv', 600, 3600);
    rememberTitle('X:\\Shows\\ep 1.mkv', 'Episode One');
    (open as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce('X:\\');
    // The purge ends by reloading the start screen, which asks Rust which of
    // the remaining files still exist.
    existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => true));
    try {
      await addExcludedFolder();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => false));
    }
    expect(Object.keys(positionsLoad())).toEqual(['C:\\Films\\a.mkv']);
    expect(titleFor('X:\\Shows\\ep 1.mkv')).toBeNull();
    persistPosition('X:\\Shows\\ep 1.mkv', 900, 3600);
    expect(Object.keys(positionsLoad())).toEqual(['C:\\Films\\a.mkv']);
  });
});

/**
 * The whitelist: with an allowed folder, nothing outside it is kept, and a change that makes
 * something private deletes what was held about it rather than hiding it — the same rule as the
 * exclusions, from the other side.
 */
describe('allowed folders', () => {
  const TORRENT = 'torrent:0123456789abcdef0123456789abcdef01234567/0';

  async function hostSays(root: string) {
    (torrentDir as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => [root, false]);
    await refreshTorrentRoot();
  }

  /** Pick `dir` in the folder dialog and add it, then let the reload after the purge settle. */
  async function allow(dir: string) {
    (open as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(dir);
    existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => true));
    try {
      await addAllowedFolder();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => false));
    }
  }

  beforeEach(() => privateThumbsForgotten.mockClear());
  afterEach(() => setKnownTorrentRoot(null));

  it('takes what lies outside the first one, on the page and on disk, and keeps it out', async () => {
    persistPosition('/Movies/a.mkv', 600, 3600);
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition('https://example.com/v', 600, 3600);
    rememberTitle('/Other/b.mkv', 'B');
    rememberLink('https://example.com/v');
    await allow('/Movies');
    expect(Object.keys(positionsLoad())).toEqual(['/Movies/a.mkv']);
    expect(titleFor('/Other/b.mkv')).toBeNull();
    expect(recentLinks()).toEqual([]);
    expect(localStorage.getItem('frameplayer.links')).toBe('[]');
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
    persistPosition('/Other/b.mkv', 900, 3600);
    persistPosition('/Movies/c.mkv', 900, 3600);
    expect(Object.keys(positionsLoad()).sort()).toEqual(['/Movies/a.mkv', '/Movies/c.mkv']);
  });

  it('lets an excluded folder inside an allowed one win', () => {
    history.prefs = { enabled: true, excluded: ['/Movies/Private'], allowed: ['/Movies'] };
    expect(isPrivatePath('/Movies/a.mkv')).toBe(false);
    expect(isPrivatePath('/Movies/Private/a.mkv')).toBe(true);
    expect(isPrivatePath('/Movies2/a.mkv')).toBe(true);
  });

  it('keeps links only with their switch, and switching it off takes them', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'], allowLinks: true };
    persistPosition('https://example.com/v', 600, 3600);
    expect(Object.keys(positionsLoad())).toHaveLength(1);
    await toggleAllowLinks();
    expect(history.prefs.allowLinks).toBe(false);
    expect(positionsLoad()).toEqual({});
    expect(isPrivatePath('https://example.com/v')).toBe(true);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
    // Switching it back on only widens: nothing to delete.
    await toggleAllowLinks();
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
  });

  it('takes what was inside one taken off while others stay, and nothing when the last goes', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/A', '/B'] };
    persistPosition('/A/x.mkv', 600, 3600);
    persistPosition('/B/y.mkv', 600, 3600);
    await removeAllowedFolder('/B');
    expect(Object.keys(positionsLoad())).toEqual(['/A/x.mkv']);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
    await removeAllowedFolder('/A');
    expect(history.prefs.allowed).toEqual([]);
    expect(Object.keys(positionsLoad())).toEqual(['/A/x.mkv']);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
    persistPosition('/C/z.mkv', 600, 3600);
    expect(positionsLoad()['/C/z.mkv']).toBeDefined();
  });

  it('judges a torrent by the folder torrents go to, and refuses it while that is not known', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    expect(isPrivatePath(TORRENT)).toBe(true);
    await hostSays('/Movies/torrents');
    expect(isPrivatePath(TORRENT)).toBe(false);
    await hostSays('/Cache/torrents');
    expect(isPrivatePath(TORRENT)).toBe(true);
  });

  it('takes only the newest answer about the torrents folder', async () => {
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    let answerOld: (v: unknown) => void = () => {};
    dir.mockImplementationOnce(() => new Promise((r) => (answerOld = r)));
    dir.mockImplementationOnce(async () => ['/New/torrents', false]);
    const older = refreshTorrentRoot();
    await refreshTorrentRoot();
    answerOld(['/Old/torrents', true]);
    await older;
    expect(knownTorrentRoot()).toBe('/New/torrents');
    // Written down for the next start, where the import is merged before the host is asked.
    expect(localStorage.getItem('frameplayer.torrentRoot')).toBe('/New/torrents');
  });

  it('keeps the last torrents folder when the host does not answer, and purges nothing', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    setKnownTorrentRoot('/Movies/torrents');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => {
      throw new Error('host away');
    });
    await refreshTorrentRoot();
    expect(knownTorrentRoot()).toBe('/Movies/torrents');
    expect(privateThumbsForgotten).not.toHaveBeenCalled();
  });

  it('applies an additional window’s whitelist changes as one, judged where they end', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/A', '/B'] };
    persistPosition('/A/x.mkv', 600, 3600);
    await adoptGuestHistoryRules({ add: [], del: [], allowDel: ['/A', '/B'], set: {} });
    expect(history.prefs.allowed).toEqual([]);
    expect(Object.keys(positionsLoad())).toEqual(['/A/x.mkv']);
    expect(privateThumbsForgotten).not.toHaveBeenCalled();
    await adoptGuestHistoryRules({ add: [], del: [], allowAdd: ['/B'], set: {} });
    expect(positionsLoad()).toEqual({});
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
  });

  it('keeps of a links list handed over whole only the links these rules keep', () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'], allowLinks: true };
    const list = JSON.stringify(['https://example.com/a', 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567', 'a.mkv']);
    expect(JSON.parse(screenGuestValue('frameplayer.links', list))).toEqual(['https://example.com/a']);
    expect(screenGuestValue('frameplayer.volume', '40')).toBe('40');
  });

  it('runs the purge an additional window marked while this player was closed', async () => {
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition('/Movies/a.mkv', 600, 3600);
    localStorage.setItem('frameplayer.history', JSON.stringify({ enabled: true, excluded: [], allowed: ['/Movies'] }));
    localStorage.setItem('frameplayer.privacyPurge', '1');
    loadHistoryPrefs();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBeNull();
    expect(Object.keys(positionsLoad())).toEqual(['/Movies/a.mkv']);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
  });

  it('keeps a marked purge while the torrents folder is unknown, and runs it on the first answer', async () => {
    // Kept before the whitelist was chosen (what an import brings over, as merge.ts leaves it).
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition(TORRENT, 600, 3600);
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    localStorage.setItem('frameplayer.privacyPurge', '1');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => {
      throw new Error('host away');
    });
    await refreshTorrentRoot();
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBe('1');
    expect(Object.keys(positionsLoad()).sort()).toEqual(['/Other/b.mkv', TORRENT].sort());
    // The folder is learned later (chosen in Settings → Torrents): the mark is used up then.
    dir.mockImplementationOnce(async () => ['/Movies/torrents', false]);
    await refreshTorrentRoot();
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBeNull();
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
  });

  it('lets a narrowing before the torrents folder is known leave torrents for that folder to decide', async () => {
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition(TORRENT, 600, 3600);
    await allow('/Movies');
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBe('1');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => ['/Cache/torrents', false]);
    await refreshTorrentRoot();
    expect(positionsLoad()).toEqual({});
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBeNull();
  });

  it('marks the purge before the host sweeps, so a first answer arriving meanwhile runs it', async () => {
    persistPosition(TORRENT, 600, 3600);
    let sweepDone: (n: number) => void = () => {};
    privateThumbsForgotten.mockImplementationOnce(() => new Promise<number>((r) => (sweepDone = r)));
    const narrowing = allow('/Movies');
    await new Promise((r) => setTimeout(r, 0));
    // The host answers while its sweep is still running: outside the whitelist.
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => ['/Cache/torrents', false]);
    await refreshTorrentRoot();
    sweepDone(0);
    await narrowing;
    await new Promise((r) => setTimeout(r, 0));
    expect(positionsLoad()).toEqual({});
  });

  it('marks the purge under a whitelist even when no store holds a torrent: the host may cache one', async () => {
    persistPosition('/Other/b.mkv', 600, 3600);
    await allow('/Movies');
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBe('1');
  });

  it('does not judge torrents by a written-down folder the host has not confirmed in this run', async () => {
    persistPosition(TORRENT, 600, 3600);
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    localStorage.setItem('frameplayer.privacyPurge', '1');
    // Written down before the folder moved into the whitelist, and the host does not answer.
    setKnownTorrentRoot('/Stale/torrents');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => {
      throw new Error('host away');
    });
    loadHistoryPrefs();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBe('1');
    // The host answers later, with the folder where it really is: inside the whitelist.
    dir.mockImplementationOnce(async () => ['/Movies/torrents', false]);
    await refreshTorrentRoot();
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBeNull();
  });

  it('leaves torrents to the host’s answer in a direct purge too, not to a written-down folder', async () => {
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition(TORRENT, 600, 3600);
    history.prefs = { enabled: false, excluded: [], allowed: ['/Movies'] };
    // Written down before the folder moved into the whitelist, and the host does not answer.
    setKnownTorrentRoot('/Stale/elsewhere');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => {
      throw new Error('host away');
    });
    await refreshTorrentRoot();
    // The history back on before the host answers: a narrowing purge, which must not use that copy.
    toggleHistory();
    await new Promise((r) => setTimeout(r, 0));
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBe('1');
    dir.mockImplementationOnce(async () => ['/Movies/torrents', false]);
    await refreshTorrentRoot();
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    expect(localStorage.getItem('frameplayer.privacyPurge')).toBeNull();
  });

  it('neither shows nor records a torrent by a written-down folder the host has not confirmed', async () => {
    persistPosition(TORRENT, 600, 3600);
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    // Written down inside the whitelist, but torrents go elsewhere now and the host does not answer.
    setKnownTorrentRoot('/Movies/stale-torrents');
    const dir = torrentDir as unknown as ReturnType<typeof vi.fn>;
    dir.mockImplementationOnce(async () => {
      throw new Error('host away');
    });
    await refreshTorrentRoot();
    expect(isPrivatePath(TORRENT)).toBe(true);
    persistPosition('torrent:ffffffffffffffffffffffffffffffffffffffff/0', 600, 3600);
    expect(Object.keys(positionsLoad())).toEqual([TORRENT]);
    // The host answers: outside the whitelist. The waiting record goes, and nothing was shown.
    await hostSays('/Cache/torrents');
    expect(positionsLoad()).toEqual({});
  });

  it('judges a remembered torrent an additional window handed over by its torrent identity', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    const hash = '0123456789abcdef0123456789abcdef01234567';
    await hostSays('/Movies/torrents');
    expect(keepsGuestEntry('frameplayer.torrents', hash)).toBe(true);
    await hostSays('/Cache/torrents');
    expect(keepsGuestEntry('frameplayer.torrents', hash)).toBe(false);
  });

  it('changes nothing without an allowed folder', () => {
    expect(isPrivatePath('/Anywhere/a.mkv')).toBe(false);
    expect(isPrivatePath('https://example.com/v')).toBe(false);
    expect(isPrivatePath(TORRENT)).toBe(false);
  });

  it('deletes nothing while the history is off, and what it made private once it is back on', async () => {
    persistPosition('/Other/b.mkv', 600, 3600);
    persistPosition('/Movies/a.mkv', 600, 3600);
    history.prefs = { ...history.prefs, enabled: false };
    await allow('/Movies');
    expect(Object.keys(positionsLoad()).sort()).toEqual(['/Movies/a.mkv', '/Other/b.mkv']);
    expect(privateThumbsForgotten).not.toHaveBeenCalled();
    toggleHistory();
    await new Promise((r) => setTimeout(r, 0));
    expect(Object.keys(positionsLoad())).toEqual(['/Movies/a.mkv']);
    expect(privateThumbsForgotten).toHaveBeenCalledTimes(1);
  });
});

describe('persistPosition', () => {
  it('writes nothing at all for a private path', () => {
    history.prefs = { enabled: true, excluded: ['/Private'] };
    persistPosition('/Private/a.mkv', 600, 3600);
    expect(positionsLoad()).toEqual({});
  });

  it('waits until the file has actually been started', () => {
    persistPosition('/f/a.mkv', 5, 3600);
    expect(positionsLoad()['/f/a.mkv']).toBeUndefined();
    persistPosition('/f/a.mkv', 20, 3600);
    expect(positionsLoad()['/f/a.mkv']).toMatchObject({ pos: 20, dur: 3600 });
  });

  it('forgets a file that has been finished', () => {
    persistPosition('/f/a.mkv', 600, 1000);
    expect(positionsLoad()['/f/a.mkv']).toBeDefined();
    persistPosition('/f/a.mkv', 980, 1000); // 98%
    expect(positionsLoad()['/f/a.mkv']).toBeUndefined();
  });

  it('forgets a file left in its closing credits', () => {
    persistPosition('/f/a.mkv', 1200, 1400, undefined, 1290);
    expect(positionsLoad()['/f/a.mkv']).toBeDefined();
    persistPosition('/f/a.mkv', 1300, 1400, undefined, 1290); // 93%, but in the credits
    expect(positionsLoad()['/f/a.mkv']).toBeUndefined();
  });

  it('can record a clip shorter than the flat threshold', () => {
    // The relative half of the floor is not optional: with a flat 15 s a 17 s
    // clip had a two-second window between "not started" and "already
    // finished", and anything under ~15.5 s could never be recorded at all.
    persistPosition('/f/clip.mkv', 1, 17); // 5% of 17 s is 0.85 s
    expect(positionsLoad()['/f/clip.mkv']).toMatchObject({ pos: 1 });
  });

  it('keeps songs out, and long audio in', () => {
    // A song starts from the top; an audiobook chapter resumes like a film.
    persistPosition('/m/01 song.flac', 90, 240);
    expect(positionsLoad()['/m/01 song.flac']).toBeUndefined();
    persistPosition('/m/chapter.mp3', 900, 3600);
    expect(positionsLoad()['/m/chapter.mp3']).toMatchObject({ pos: 900 });
    // A record from before the rule goes as the song plays.
    localStorage.setItem(POSITIONS, JSON.stringify({ '/m/old.mp3': { pos: 60, dur: 200, ts: 1 } }));
    persistPosition('/m/old.mp3', 70, 200);
    expect(positionsLoad()['/m/old.mp3']).toBeUndefined();
  });

  it('keeps the title a real one, and never lets a null erase it', () => {
    // mpv reports `media-title` a beat after the file opens; the null in
    // between must not wipe what an earlier viewing recorded.
    persistPosition('/f/a.mkv', 20, 3600, 'The Real Title');
    expect(positionsLoad()['/f/a.mkv'].title).toBe('The Real Title');
    persistPosition('/f/a.mkv', 25, 3600, undefined);
    expect(positionsLoad()['/f/a.mkv'].title).toBe('The Real Title');
  });

  it('records the openable source beside the identity', () => {
    // The id answers "which video is this", `src` answers "how do I open it",
    // and for anything but a local file they are different strings.
    const url = 'https://youtu.be/abc?si=tracking';
    persistPosition(url, 30, 600);
    const entry = Object.entries(positionsLoad())[0];
    expect(entry[0]).not.toContain('si=');
    expect(entry[1].src).toBe(url);
  });
});

describe('remembered tracks', () => {
  it('gives a local file a folder scope, so the next episode inherits', () => {
    rememberTrack('/Show/S01E01.mkv', 'audio', {
      lang: 'ru',
      title: null,
      codec: null,
      forced: false,
      index: 1,
    });
    // The neighbor has no entry of its own and picks the folder's up.
    expect(trackWishFor('/Show/S01E02.mkv', 'audio')).toMatchObject({ lang: 'ru' });
    // A different folder does not.
    expect(trackWishFor('/Other/S01E02.mkv', 'audio')).toBeNull();
  });

  it('gives a network source no folder scope', () => {
    // A URL has no folder: taking one would put every video on a site into a
    // single `youtube.com/watch` bucket deciding the dub for all of them.
    //
    // Guarded on **both** sides — the write does not create a folder entry and
    // the read does not consult one — so each has to be asserted separately.
    // This test started by checking only the read, which meant the write guard
    // could have been deleted without anything noticing.
    rememberTrack('https://youtube.com/watch?v=one', 'audio', {
      lang: 'ru',
      title: null,
      codec: null,
      forced: false,
      index: 1,
    });
    expect(localStorage.getItem('frameplayer.tracks.folder')).toBeNull();
    expect(trackWishFor('https://youtube.com/watch?v=two', 'audio')).toBeNull();
    expect(trackWishFor('https://youtube.com/watch?v=one', 'audio')).toMatchObject({ lang: 'ru' });
  });

  it('gives a torrent a folder scope, so the next episode inherits the dub', () => {
    // The bug this exists for: an episode plays from a loopback URL, so it read
    // as a network source and lost the folder scope on both sides — every
    // episode of a season an island. Picking a dub on the first one taught the
    // second nothing, and mpv's `alang` then took the first track of the right
    // language, which on a release carrying seven Russian dubs is the wrong one.
    const HASH = '78bcf88ca2dca689d8e0ac2551b7a38e9a404773';
    const ep = (i: number) => `http://127.0.0.1:51234/t/${HASH}/${i}/ep${i}.mkv`;
    rememberTrack(ep(0), 'audio', {
      lang: 'rus',
      title: 'Lostfilm',
      codec: 'eac3',
      forced: false,
      index: 2,
    });
    // The next episode of the same torrent, which has no entry of its own.
    expect(trackWishFor(ep(1), 'audio')).toMatchObject({ title: 'Lostfilm' });
    // A different torrent does not inherit it.
    const other = `http://127.0.0.1:51234/t/${'a'.repeat(40)}/1/ep1.mkv`;
    expect(trackWishFor(other, 'audio')).toBeNull();
    // And the port is not part of the scope: it belongs to the session and is a
    // different number next launch, which is the whole reason ids are not URLs.
    expect(trackWishFor(ep(1).replace('51234', '60000'), 'audio')).toMatchObject({
      title: 'Lostfilm',
    });
  });

  it('files a torrent under the same string the torrent purge asks about', () => {
    // The folder key doubles as `purgeTorrentHistory`'s prefix, so forgetting a
    // season takes the dub chosen for it. Spelled apart, the leak is silent —
    // a purge that misses one store looks exactly like one that worked.
    const HASH = '78bcf88ca2dca689d8e0ac2551b7a38e9a404773';
    rememberTrack(`http://127.0.0.1:51234/t/${HASH}/0/ep0.mkv`, 'audio', {
      lang: 'rus',
      title: 'Lostfilm',
      codec: 'eac3',
      forced: false,
      index: 2,
    });
    expect(localStorage.getItem('frameplayer.tracks.folder')).not.toBeNull();
    purgeTorrentHistory(HASH);
    expect(JSON.parse(localStorage.getItem('frameplayer.tracks.folder')!)).toEqual({});
  });

  it('records nothing for a private path, and answers nothing about one', () => {
    history.prefs = { enabled: true, excluded: ['/Private'] };
    rememberTrack('/Private/a.mkv', 'audio', {
      lang: 'ru',
      title: null,
      codec: null,
      forced: false,
      index: 0,
    });
    expect(localStorage.getItem('frameplayer.tracks')).toBeNull();
    expect(trackWishFor('/Private/a.mkv', 'audio')).toBeNull();
  });

  it('stores "no subtitles" as a choice rather than as an absence', () => {
    rememberTrack('/f/a.mkv', 'sub', 'no');
    expect(trackWishFor('/f/a.mkv', 'sub')).toBe('no');
  });
});

describe('the picture`s shape', () => {
  const HASH = '78bcf88ca2dca689d8e0ac2551b7a38e9a404773';
  const ep = (i: number, port = 51234) => `http://127.0.0.1:${port}/t/${HASH}/${i}/ep${i}.mkv`;

  it('gives back the shape a source was shown at, and its folder`s for a neighbor', () => {
    rememberShape('/Clips/a.mp4', { w: 1080, h: 1920 });
    expect(rememberedShape('/Clips/a.mp4')).toEqual({ w: 1080, h: 1920 });
    expect(rememberedShape('/Clips/b.mp4')).toEqual({ w: 1080, h: 1920 });
    // Asked for the source's own record alone, the neighbor has none.
    expect(rememberedShape('/Clips/b.mp4', false)).toBeNull();
    expect(rememberedShape('/Films/c.mkv')).toBeNull();
  });

  it('keeps a torrent`s episode by what it is, not by the session`s port', () => {
    rememberShape(ep(0), { w: 1920, h: 804 });
    expect(rememberedShape(ep(0, 60000))).toEqual({ w: 1920, h: 804 });
    // The next episode of the season, never opened.
    expect(rememberedShape(ep(1))).toEqual({ w: 1920, h: 804 });
  });

  it('gives a link its own shape and no site-wide one', () => {
    rememberShape('https://youtube.com/watch?v=one', { w: 1080, h: 1920 });
    expect(rememberedShape('https://youtube.com/watch?v=one')).toEqual({ w: 1080, h: 1920 });
    expect(rememberedShape('https://youtube.com/watch?v=two')).toBeNull();
    expect(localStorage.getItem('frameplayer.shapes.folder')).toBeNull();
  });

  it('does not give a sound file a picture`s shape', () => {
    rememberShape('/Music/clip.mp4', { w: 1920, h: 1080 });
    expect(rememberedShape('/Music/song.flac')).toBeNull();
  });

  it('records nothing for a private path, and answers nothing about one', () => {
    history.prefs = { enabled: true, excluded: ['/Private'] };
    rememberShape('/Private/a.mp4', { w: 1080, h: 1920 });
    expect(localStorage.getItem('frameplayer.shapes')).toBeNull();
    expect(localStorage.getItem('frameplayer.shapes.folder')).toBeNull();
    expect(rememberedShape('/Private/a.mp4')).toBeNull();
  });

  it('records nothing with the history off', () => {
    history.prefs = { enabled: false, excluded: [] };
    rememberShape('/Clips/a.mp4', { w: 1080, h: 1920 });
    expect(localStorage.getItem('frameplayer.shapes')).toBeNull();
  });

  it('writes the same shape only once', () => {
    rememberShape('/Clips/a.mp4', { w: 1080, h: 1920 });
    const set = vi.spyOn(localStorage, 'setItem');
    rememberShape('/Clips/a.mp4', { w: 1080, h: 1920 });
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
  });

  it('reads a store that is not a map as empty', () => {
    localStorage.setItem('frameplayer.shapes', 'null');
    expect(rememberedShape('/Clips/a.mp4')).toBeNull();
    rememberShape('/Clips/a.mp4', { w: 1080, h: 1920 });
    expect(rememberedShape('/Clips/a.mp4')).toEqual({ w: 1080, h: 1920 });
  });
});

describe('titles', () => {
  it('keys a title by identity, so two spellings of a link agree', () => {
    rememberTitle('https://youtube.com/watch?v=abc', 'The Video');
    expect(titleFor('https://youtu.be/abc')).toBeNull(); // a different URL entirely
    expect(titleFor('https://youtube.com/watch?v=abc&si=x')).toBe('The Video');
  });

  it('refuses to record one for a private path', () => {
    history.prefs = { enabled: true, excluded: ['/Private'] };
    rememberTitle('/Private/a.mkv', 'Something');
    expect(titleFor('/Private/a.mkv')).toBeNull();
  });

  it('ignores an empty title', () => {
    rememberTitle('/f/a.mkv', '   ');
    expect(titleFor('/f/a.mkv')).toBeNull();
  });
});

describe('a corrupt store', () => {
  it('reads as empty rather than throwing', () => {
    localStorage.setItem(POSITIONS, 'not json');
    expect(positionsLoad()).toEqual({});
    // ...and a write over it still works.
    persistPosition('/f/a.mkv', 20, 3600);
    expect(positionsLoad()['/f/a.mkv']).toBeDefined();
  });
});

/**
 * Forgetting, and the three ways to ask for it.
 *
 * These are the tests with the same shape as the privacy ones and the same cost
 * of being wrong: what is left behind is invisible. The start screen shows
 * nothing about a purged folder whether or not its titles are still in
 * localStorage, so the only way to find out is to look — which is what this
 * does, by writing into every store and then reading all of them back.
 *
 * The store list is deliberately restated here rather than imported. A test
 * that walked the same registry the code walks would pass for a store the
 * registry has forgotten, which is the one failure worth catching.
 */
describe('purging', () => {
  const STORES = {
    positions: 'frameplayer.positions',
    tracks: 'frameplayer.tracks',
    folderTracks: 'frameplayer.tracks.folder',
    shapes: 'frameplayer.shapes',
    folderShapes: 'frameplayer.shapes.folder',
    titles: 'frameplayer.titles',
    subs: 'frameplayer.subs',
    resume: 'frameplayer.resume',
    links: 'frameplayer.links',
    torrents: 'frameplayer.torrents',
    seen: 'frameplayer.seen',
    upNext: 'frameplayer.upnext',
  };

  /// Write one entry about a file into every store that holds one.
  function seedFile(path: string, folder: string) {
    localStorage.setItem(STORES.positions, JSON.stringify({ [path]: { pos: 60, dur: 600 } }));
    localStorage.setItem(STORES.tracks, JSON.stringify({ [path]: { ts: 1 } }));
    localStorage.setItem(STORES.folderTracks, JSON.stringify({ [folder]: { ts: 1 } }));
    localStorage.setItem(STORES.shapes, JSON.stringify({ [path]: { w: 1080, h: 1920, ts: 1 } }));
    localStorage.setItem(STORES.folderShapes, JSON.stringify({ [folder.toLowerCase()]: { w: 1080, h: 1920, ts: 1 } }));
    localStorage.setItem(STORES.titles, JSON.stringify({ [path]: 'A Film' }));
    localStorage.setItem(STORES.subs, JSON.stringify({ [`${path}.ru.srt`]: 'ab'.repeat(32) }));
    localStorage.setItem(STORES.resume, JSON.stringify({ path, pos: 60 }));
    localStorage.setItem(STORES.seen, JSON.stringify({ [path]: { ts: 1, pos: 600, dur: 600, src: path, done: true } }));
    localStorage.setItem(STORES.upNext, JSON.stringify({ [`${folder}/next.mkv`]: { ts: 1, src: `${folder}/next.mkv` } }));
    // Not about this file, and that is the point: a magnet names a season as
    // plainly as a position names a film, and it holds which episodes were
    // finished. "Forget everything" left every one of them behind until this
    // store joined the list.
    localStorage.setItem(
      STORES.torrents,
      JSON.stringify({ abc: { infoHash: 'abc', magnet: 'magnet:?xt=urn:btih:abc', watched: ['e1'] } }),
    );
  }

  /// `links` and `torrents` are keyed by something that is not a path, so a
  /// folder exclusion legitimately leaves them alone; `clearHistory` checks
  /// them by name instead.
  const leftovers = () =>
    Object.entries(STORES)
      .filter(([name]) => name !== 'links' && name !== 'torrents')
      .filter(([, key]) => {
        const raw = localStorage.getItem(key);
        if (raw === null) return false;
        const value = JSON.parse(raw);
        return Array.isArray(value) ? value.length > 0 : Object.keys(value ?? {}).length > 0;
      })
      .map(([name]) => name);

  it('leaves nothing behind when a folder is excluded', async () => {
    seedFile('/Private/a.mkv', '/Private');
    await addExcludedFolder();
    expect(leftovers()).toEqual([]);
  });

  it('adds the folder to the list before deleting, so a racing write is refused', async () => {
    // The position timer fires every ~5 s and the purge ends in a round trip to
    // Rust, so a write genuinely does land in the middle of this — which is the
    // only moment the ordering can be observed at all. The thumbnail call is the
    // seam: it happens after the stores are emptied, so a write arriving there
    // survives unless the folder is *already* excluded and `persistPosition`
    // refuses it. Ordered the other way this entry comes back for good.
    seedFile('/Private/a.mkv', '/Private');
    thumbsForgotten.mockImplementationOnce(async () => {
      persistPosition('/Private/a.mkv', 600, 3600);
      return 0;
    });
    await addExcludedFolder();
    expect(history.prefs.excluded).toContain('/Private');
    expect(leftovers()).toEqual([]);
  });

  it('purges a bare list of subtitle paths by path, not by index', async () => {
    localStorage.setItem(STORES.subs, JSON.stringify(['/Private/a.en.srt', '/Films/b.en.srt']));
    await addExcludedFolder();
    expect(JSON.parse(localStorage.getItem(STORES.subs)!)).toEqual({ '/Films/b.en.srt': null });
  });

  it('leaves a neighboring folder with a similar name alone', async () => {
    localStorage.setItem(
      STORES.titles,
      JSON.stringify({ '/Private/a.mkv': 'gone', '/Private2/b.mkv': 'kept' }),
    );
    await addExcludedFolder();
    expect(JSON.parse(localStorage.getItem(STORES.titles)!)).toEqual({ '/Private2/b.mkv': 'kept' });
  });

  it('leaves nothing behind when the history is cleared', async () => {
    // The bug this pins: `clearHistory` named three keys by hand and cleared
    // three of six. The titles store survived — and keyed by source id, which
    // for a local file is the path, that store on its own is a list of
    // everything ever watched.
    seedFile('/Films/a.mkv', '/Films');
    localStorage.setItem(STORES.links, JSON.stringify(['https://x.test/v']));
    await clearHistory();
    expect(leftovers()).toEqual([]);
    expect(localStorage.getItem(STORES.links)).toBe(null);
    expect(localStorage.getItem(STORES.torrents)).toBe(null);
  });

  describe('purgeTorrentHistory', () => {
    const HASH = 'ABCDEF0123456789abcdef0123456789abcdef01';
    const id = (i: number) => `torrent:${HASH.toLowerCase()}/${i}`;
    /// What a torrent episode is actually opened from: the port belongs to the
    /// session and is gone by the next launch, which is why the id above is what
    /// gets stored.
    const stream = (i: number) => `http://127.0.0.1:51234/t/${HASH.toLowerCase()}/${i}/ep${i}.mkv`;

    // **Seeded through the writer, not by hand.** These entries used to be
    // written straight into localStorage as `{ pos: 1 }`, and that one omission
    // is what let this whole describe pass over a purge that did not work:
    // `persistPosition` always stores `src` beside the position, the store list
    // read the identity out of `src`, and for a torrent that is a loopback URL
    // rather than anything `torrent:<hash>/` matches. Every real episode
    // survived being forgotten. A fixture that cannot be produced by the app is
    // not a fixture.
    beforeEach(() => {
      persistPosition(stream(0), 60, 600);
      persistPosition(stream(1), 60, 600);
      persistPosition('/Films/a.mkv', 60, 600);
      localStorage.setItem(STORES.titles, JSON.stringify({ [id(0)]: 'S01E01', '/Films/a.mkv': 'A' }));
    });

    it('takes every episode of the torrent and nothing else', () => {
      purgeTorrentHistory(HASH);
      expect(Object.keys(positionsLoad())).toEqual(['/Films/a.mkv']);
      expect(JSON.parse(localStorage.getItem(STORES.titles)!)).toEqual({ '/Films/a.mkv': 'A' });
    });

    it('takes an entry written before positions carried a source', () => {
      // Records from before source ids existed have no `src` at all, and the
      // store falls back to the key for them. They are the only entries the old
      // reading was right about, so they need their own case now.
      localStorage.setItem(
        STORES.positions,
        JSON.stringify({ [id(0)]: { pos: 1 }, '/Films/a.mkv': { pos: 3 } }),
      );
      purgeTorrentHistory(HASH);
      expect(Object.keys(positionsLoad())).toEqual(['/Films/a.mkv']);
    });

    it('matches the hash whatever case either side arrives in', () => {
      // Both sides, and they fail differently. The *argument* is upper-case
      // whenever it comes from a folder name in the older layout, which is the
      // mismatch that once cost a torrent its "continue watching" line. The
      // *stored id* is lower-case everywhere the current code writes one
      // (`torrentId` and `parseTorrentUrl` both normalize), so that half is
      // defense against a store this build did not write — an entry left by an
      // older version, or edited by hand. Cheap, and the alternative is an
      // orphan nothing can ever delete.
      localStorage.setItem(
        STORES.positions,
        JSON.stringify({ [`torrent:${HASH.toUpperCase()}/0`]: { pos: 1 }, '/Films/a.mkv': { pos: 3 } }),
      );
      purgeTorrentHistory(HASH.toUpperCase());
      expect(Object.keys(positionsLoad())).toEqual(['/Films/a.mkv']);
    });

    it('does not touch the path-keyed stores, which cannot hold a torrent', () => {
      localStorage.setItem(STORES.resume, JSON.stringify({ path: '/Films/a.mkv', pos: 60 }));
      purgeTorrentHistory(HASH);
      expect(localStorage.getItem(STORES.resume)).not.toBe(null);
    });
  });

  /**
   * Forgetting one card, which is the same mistake one scale down.
   *
   * It was reported as "I delete something from the history and it is back after
   * a restart", and the restart is a red herring: the card leaves the in-memory
   * list immediately, so nothing re-reads localStorage until the next visit to
   * the start screen. What was actually happening is that the delete was aimed
   * at `item.path` — how to open the video — while every store is keyed by what
   * it is, and the two agree only for a local file.
   */
  describe('forgetRecent', () => {
    const HASH = 'abcdef0123456789abcdef0123456789abcdef01';

    it('forgets a torrent episode, whose path is a loopback URL', () => {
      const stream = `http://127.0.0.1:51234/t/${HASH}/3/ep3.mkv`;
      persistPosition(stream, 60, 600);
      expect(Object.keys(positionsLoad())).toEqual([`torrent:${HASH}/3`]);
      forgetRecent(stream);
      expect(positionsLoad()).toEqual({});
    });

    it('forgets a link whose id is not the URL it was opened from', () => {
      // A share button hands over `?si=<tracking>`, which `sourceId` strips —
      // so this is the ordinary case for a link, not an exotic one.
      const shared = 'https://youtu.be/ID?si=track';
      persistPosition(shared, 60, 600);
      expect(Object.keys(positionsLoad())).toEqual(['https://youtu.be/ID']);
      forgetRecent(shared);
      expect(positionsLoad()).toEqual({});
    });

    it('forgets a local file, where the two have always agreed', () => {
      persistPosition('/Films/a.mkv', 60, 600);
      forgetRecent('/Films/a.mkv');
      expect(positionsLoad()).toEqual({});
    });

    it('takes the remembered title with it', () => {
      // Left behind by the two hand-written deletes, and keyed by identity —
      // which for a local file is the path, so this store on its own is a list
      // of everything ever watched.
      persistPosition('/Films/a.mkv', 60, 600);
      rememberTitle('/Films/a.mkv', 'A Film');
      forgetRecent('/Films/a.mkv');
      expect(titleFor('/Films/a.mkv')).toBe(null);
    });

    it('leaves the torrent it belongs to alone', () => {
      // One episode is not the season: the magnet is what reopens the rest, and
      // the store that holds it is filed under `torrent:<hash>/` rather than
      // under any one episode's id.
      localStorage.setItem(
        STORES.torrents,
        JSON.stringify({ [HASH]: { infoHash: HASH, magnet: `magnet:?xt=urn:btih:${HASH}` } }),
      );
      persistPosition(`http://127.0.0.1:51234/t/${HASH}/3/ep3.mkv`, 60, 600);
      forgetRecent(`http://127.0.0.1:51234/t/${HASH}/3/ep3.mkv`);
      expect(Object.keys(JSON.parse(localStorage.getItem(STORES.torrents)!))).toEqual([HASH]);
    });

    it('leaves the neighboring episodes alone', () => {
      persistPosition(`http://127.0.0.1:51234/t/${HASH}/3/ep3.mkv`, 60, 600);
      persistPosition(`http://127.0.0.1:51234/t/${HASH}/4/ep4.mkv`, 60, 600);
      forgetRecent(`http://127.0.0.1:51234/t/${HASH}/3/ep3.mkv`);
      expect(Object.keys(positionsLoad())).toEqual([`torrent:${HASH}/4`]);
    });
  });
});

/**
 * The start screen's own data: the pins, the removal that can be taken back,
 * the file that was found again. All of it names what was watched, so every
 * rule above holds for it too.
 */
describe('the start screen', () => {
  const PINS = 'frameplayer.pins';
  const JA = { lang: 'ja', title: null, codec: null, forced: false, index: 0 };
  const pins = () => Object.keys(JSON.parse(localStorage.getItem(PINS) ?? '{}'));
  /// "Continue watching": what is in "Recently watched" alone is not on it.
  const names = () => history.recent.filter((r) => !r.seenOnly).map((r) => r.path);
  const seenNames = () => seenCards(history.recent, 100).map((g) => g.head.path);
  const there = (...paths: string[]) =>
    existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map((p) => paths.includes(p)));
  const card = (path: string) => history.recent.find((r) => r.path === path)!;

  beforeEach(() => {
    forgetUndo();
    history.recent = [];
    existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => true));
  });
  afterEach(() => {
    existing.mockImplementation(async (args: { paths: string[] }) => args.paths.map(() => false));
  });

  it('keeps a file that is not there, and says so', async () => {
    persistPosition('/f/a.mkv', 600, 3600);
    persistPosition('/f/b.mkv', 600, 3600);
    there('/f/b.mkv');
    await loadRecent();
    expect(card('/f/a.mkv').missing).toBe(true);
    expect(card('/f/b.mkv').missing).toBe(false);
  });

  it('ends a read that a newer one overtook with the list published', async () => {
    persistPosition('/f/a.mkv', 600, 3600);
    history.recent = [];
    let first = () => {};
    let second = () => {};
    const answer = (paths: string[], take: (done: () => void) => void) => new Promise<boolean[]>((r) => take(() => r(paths.map(() => true))));
    existing.mockImplementationOnce((a: { paths: string[] }) => answer(a.paths, (done) => (first = done)));
    existing.mockImplementationOnce((a: { paths: string[] }) => answer(a.paths, (done) => (second = done)));
    let ended = false;
    const old = loadRecent().then(() => (ended = true));
    void loadRecent();
    first();
    await new Promise((r) => setTimeout(r, 0));
    expect(ended).toBe(false);
    second();
    await old;
    expect(names()).toHaveLength(1);
  });

  it('keeps what is pinned after it was finished, in a key of its own', async () => {
    persistPosition('/f/a.mkv', 600, 1000, 'A');
    await loadRecent();
    const before = localStorage.getItem(POSITIONS);
    setPinned([card('/f/a.mkv')], true);
    expect(localStorage.getItem(POSITIONS)).toBe(before);
    persistPosition('/f/a.mkv', 990, 1000);
    await loadRecent();
    expect(card('/f/a.mkv')).toMatchObject({ pinned: true, pos: 0, name: 'A' });
    setPinned([card('/f/a.mkv')], false);
    expect(names()).toEqual([]);
    expect(pins()).toEqual([]);
  });

  it('pins nothing private, and shows no pin that has become private', async () => {
    persistPosition('/Private/a.mkv', 600, 3600);
    await loadRecent();
    const item = { ...card('/Private/a.mkv') };
    setPinned([item], true);
    history.prefs = { enabled: true, excluded: ['/Private'] };
    await loadRecent();
    expect(names()).toEqual([]);
    localStorage.clear();
    setPinned([item], true);
    expect(pins()).toEqual([]);
    history.prefs = { enabled: false, excluded: [] };
    setPinned([item], true);
    expect(pins()).toEqual([]);
  });

  it('loses the pins of an excluded folder, a forgotten card and a cleared history', async () => {
    for (const p of ['/Private/a.mkv', '/f/b.mkv', '/f/c.mkv']) persistPosition(p, 600, 3600);
    await loadRecent();
    setPinned(history.recent, true);
    await addExcludedFolder();
    expect(pins().sort()).toEqual(['/f/b.mkv', '/f/c.mkv']);
    forgetRecent('/f/b.mkv');
    expect(pins()).toEqual(['/f/c.mkv']);
    await clearHistory();
    expect(pins()).toEqual([]);
  });

  it('keeps what was watched, finished files included, in "Recently watched"', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    persistPosition('/f/a.mkv', 600, 3600, 'A');
    now.mockReturnValue(2000);
    persistPosition('/f/b.mkv', 3590, 3600, 'B');
    // Not started: nothing to come back to.
    persistPosition('/f/c.mkv', 5, 3600);
    now.mockRestore();
    await loadRecent();
    expect(names()).toEqual(['/f/a.mkv']);
    expect(seenNames()).toEqual(['/f/b.mkv', '/f/a.mkv']);
    expect(card('/f/b.mkv')).toMatchObject({ done: true, seenOnly: true, name: 'B' });
    expect(card('/f/a.mkv').done).toBe(false);
  });

  it('keeps no more files than the limit says, the newest', async () => {
    const now = vi.spyOn(Date, 'now');
    for (let i = 0; i < 12; i++) {
      now.mockReturnValue(1000 + i);
      persistPosition(`/f/${i}.mkv`, 3590, 3600);
    }
    now.mockRestore();
    setSeenLimit(10);
    await loadRecent();
    expect(seenNames()).toHaveLength(10);
    expect(seenNames()[0]).toBe('/f/11.mkv');
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.seen')!))).toHaveLength(10);
    setSeenLimit(30);
  });

  describe('with folders chosen for it', () => {
    const picks = (dir: string) => (open as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(dir);
    const shownNames = () => shownOnHome(history.recent).map((r) => r.path);
    const storage = () => Object.fromEntries(Object.keys(localStorage).filter((k) => k !== 'frameplayer.homeFolders').map((k) => [k, localStorage.getItem(k)]));
    afterEach(() => {
      setHomeFolders([]);
      history.prefs = { enabled: true, excluded: [] };
    });

    it('hides the rest and deletes nothing, and shows it all again without them', async () => {
      persistPosition('/Movies/a.mkv', 600, 3600);
      persistPosition('/Desktop/clip.mkv', 600, 3600);
      await loadRecent();
      const before = storage();
      picks('/Movies');
      await addHomeFolder();
      await loadRecent();
      expect(home.folders).toEqual(['/Movies']);
      expect(shownNames()).toEqual(['/Movies/a.mkv']);
      expect(storage()).toEqual(before);
      // Still recorded, and no rule of what may be kept has moved.
      expect(isPrivatePath('/Desktop/clip.mkv')).toBe(false);
      persistPosition('/Desktop/clip.mkv', 900, 3600);
      expect(positionsLoad()['/Desktop/clip.mkv'].pos).toBe(900);
      removeHomeFolder('/Movies');
      await loadRecent();
      expect(shownNames().sort()).toEqual(['/Desktop/clip.mkv', '/Movies/a.mkv']);
    });

    it('does not show what the privacy rules hide', async () => {
      persistPosition('/Movies/Private/a.mkv', 600, 3600);
      setHomeFolders(['/Movies']);
      history.prefs = { enabled: true, excluded: ['/Movies/Private'] };
      await loadRecent();
      expect(shownNames()).toEqual([]);
    });

    it('counts "Recently watched" by what is shown, and keeps as many of the rest', async () => {
      const now = vi.spyOn(Date, 'now');
      let at = 1000;
      const watch = (path: string) => {
        now.mockReturnValue(++at);
        persistPosition(path, 3590, 3600);
      };
      history.prefs = { enabled: true, excluded: [], seenLimit: 10 };
      setHomeFolders(['/Movies']);
      for (let i = 0; i < 8; i++) watch(`/Movies/${i}.mkv`);
      for (let i = 0; i < 25; i++) watch(`/Desktop/${i}.mkv`);
      now.mockRestore();
      await loadRecent();
      expect(shownNames()).toHaveLength(8);
      const kept = Object.keys(JSON.parse(localStorage.getItem('frameplayer.seen')!));
      expect(kept.filter((p) => p.startsWith('/Desktop'))).toHaveLength(10);
      // Without the folders: the newest ten of all, as if they had never been chosen.
      setHomeFolders([]);
      await loadRecent();
      expect(seenNames()).toEqual(Array.from({ length: 10 }, (_, i) => `/Desktop/${24 - i}.mkv`));
    });

    it('keeps a pinned card, and lets it go with its pin', async () => {
      persistPosition('/Desktop/a.mkv', 600, 3600);
      setHomeFolders(['/Movies']);
      await loadRecent();
      setPinned([card('/Desktop/a.mkv')], true);
      expect(shownNames()).toEqual(['/Desktop/a.mkv']);
      setPinned([card('/Desktop/a.mkv')], false);
      expect(shownNames()).toEqual([]);
      expect(names()).toEqual(['/Desktop/a.mkv']);
    });
  });

  it('is not cleared with "continue watching", and goes with the history', async () => {
    persistPosition('/f/a.mkv', 3590, 3600);
    await loadRecent();
    clearRecent();
    await loadRecent();
    expect(seenNames()).toEqual(['/f/a.mkv']);
    await clearHistory();
    await loadRecent();
    expect(seenNames()).toEqual([]);
  });

  it('offers the next file of a queue from its beginning until it is watched', async () => {
    persistPosition('/f/e1.mkv', 3590, 3600);
    rememberUpNext('/f/e1.mkv', '/f/e2.mkv', 'Two');
    await loadRecent();
    expect(names()).toEqual(['/f/e2.mkv']);
    expect(card('/f/e2.mkv')).toMatchObject({ next: true, pos: 0, name: 'Two' });
    // A few seconds in, and closed: still the card to come back to.
    persistPosition('/f/e2.mkv', 5, 3600);
    await loadRecent();
    expect(card('/f/e2.mkv').next).toBe(true);
    // Past its start: its own position is the card.
    persistPosition('/f/e2.mkv', 60, 3600);
    await loadRecent();
    expect(card('/f/e2.mkv').next).toBeUndefined();
    expect(JSON.parse(localStorage.getItem('frameplayer.upnext')!)).toEqual({});
  });

  it('offers no next file that has a place of its own, nor one in an excluded folder', async () => {
    persistPosition('/f/e2.mkv', 60, 3600);
    rememberUpNext('/f/e1.mkv', '/f/e2.mkv');
    expect(localStorage.getItem('frameplayer.upnext')).toBeNull();
    await addExcludedFolder();
    rememberUpNext('/f/e1.mkv', '/Private/e2.mkv');
    expect(localStorage.getItem('frameplayer.upnext')).toBeNull();
  });

  it('offers no next file that was already finished, and keeps it as watched', async () => {
    persistPosition('/f/e2.mkv', 3590, 3600);
    rememberUpNext('/f/e1.mkv', '/f/e2.mkv');
    expect(localStorage.getItem('frameplayer.upnext')).toBeNull();
    // One offered first and finished since: "Recently watched" alone, as watched.
    localStorage.setItem('frameplayer.upnext', JSON.stringify({ '/f/e3.mkv': { ts: 1, src: '/f/e3.mkv' } }));
    persistPosition('/f/e3.mkv', 3590, 3600);
    localStorage.setItem('frameplayer.upnext', JSON.stringify({ '/f/e3.mkv': { ts: 1, src: '/f/e3.mkv' } }));
    await loadRecent();
    expect(card('/f/e3.mkv')).toMatchObject({ done: true, seenOnly: true, dur: 3600 });
    expect(card('/f/e3.mkv').next).toBeUndefined();
  });

  it('clears the next files with the list they are part of', async () => {
    rememberUpNext('/f/e1.mkv', '/f/e2.mkv');
    await loadRecent();
    clearRecent();
    await loadRecent();
    expect(names()).toEqual([]);
  });

  it('clears the pins with the list they are part of', async () => {
    persistPosition('/f/a.mkv', 600, 3600);
    await loadRecent();
    setPinned(history.recent, true);
    clearRecent();
    expect(pins()).toEqual([]);
    expect(names()).toEqual([]);
  });

  it('removes at once and puts everything back when asked', async () => {
    persistPosition('/f/a.mkv', 600, 3600, 'A');
    rememberTitle('/f/a.mkv', 'A');
    rememberTrack('/f/a.mkv', 'audio', JA);
    await loadRecent();
    setPinned(history.recent, true);
    const kept = { ...localStorage };
    forgetRecents([card('/f/a.mkv')], 'A');
    expect(history.removedName).toBe('A');
    expect(positionsLoad()).toEqual({});
    expect(pins()).toEqual([]);
    expect(titleFor('/f/a.mkv')).toBeNull();
    undoForget();
    expect({ ...localStorage }).toEqual(kept);
    expect(history.removedName).toBeNull();
  });

  it('never writes back over what came since, nor into what has become private', async () => {
    persistPosition('/f/a.mkv', 600, 3600);
    await loadRecent();
    forgetRecents([card('/f/a.mkv')], 'A');
    persistPosition('/f/a.mkv', 900, 3600);
    undoForget();
    expect(positionsLoad()['/f/a.mkv'].pos).toBe(900);

    await loadRecent();
    forgetRecents([card('/f/a.mkv')], 'A');
    history.prefs = { enabled: true, excluded: ['/f'] };
    undoForget();
    expect(positionsLoad()).toEqual({});
  });

  it('has nothing to put back once the history was cleared', async () => {
    persistPosition('/f/a.mkv', 600, 3600);
    await loadRecent();
    forgetRecents([card('/f/a.mkv')], 'A');
    await clearHistory();
    undoForget();
    expect(positionsLoad()).toEqual({});
  });

  it('files a found file and its neighbors under where they are', async () => {
    persistPosition('/old/S01E01.mkv', 600, 3600);
    persistPosition('/old/S01E02.mkv', 700, 3600);
    persistPosition('/old/S01E03.mkv', 800, 3600);
    rememberTrack('/old/S01E01.mkv', 'audio', JA);
    there('/new/S01E01.mkv', '/new/S01E02.mkv');
    await loadRecent();
    setPinned([card('/old/S01E01.mkv')], true);
    expect(await relocateRecent(card('/old/S01E01.mkv'), '/new/S01E01.mkv')).toBe(true);
    expect(Object.keys(positionsLoad()).sort()).toEqual(['/new/S01E01.mkv', '/new/S01E02.mkv', '/old/S01E03.mkv']);
    expect(positionsLoad()['/new/S01E02.mkv']).toMatchObject({ pos: 700, src: '/new/S01E02.mkv' });
    expect(pins()).toEqual(['/new/S01E01.mkv']);
    expect(trackWishFor('/new/S01E01.mkv', 'audio')).toEqual(JA);
    expect(card('/new/S01E01.mkv')).toMatchObject({ missing: false, pinned: true });
  });

  it('records nothing of a file found in an excluded folder', async () => {
    persistPosition('/old/a.mkv', 600, 3600);
    there();
    await loadRecent();
    history.prefs = { enabled: true, excluded: ['/Private'] };
    expect(await relocateRecent(card('/old/a.mkv'), '/Private/a.mkv')).toBe(false);
    expect(Object.keys(positionsLoad())).toEqual(['/old/a.mkv']);
  });

  it('reads the positions version 1 wrote', async () => {
    localStorage.setItem(POSITIONS, JSON.stringify({ '/f/old.mkv': { pos: 60, dur: 600, ts: 5 } }));
    await loadRecent();
    expect(card('/f/old.mkv')).toMatchObject({ name: 'old', pos: 60, pinned: false });
  });
});

describe('link posters switched off', () => {
  it('keeps a frame read before the switch off a card that had none yet', async () => {
    const url = 'https://example.com/film.mp4';
    persistPosition(url, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    // The saved poster's read is a task: it can land after the purge and the cleanup.
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    await toggleLinkPosters();
    land(new ArrayBuffer(64));
    await reading;
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
  });

  it('installs nothing on a link card while they are off, whatever a read finds on disk', async () => {
    const url = 'https://example.com/other.mp4';
    persistPosition(url, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    history.prefs = { ...history.prefs, linkPosters: false };
    // A frame filed as the switch went off is on disk until its capture deletes it again: no read
    // is started for the card, and none would be shown (`posterAllowed`).
    savedPoster.mockClear();
    await wantPosters([{ id, width: 384, wide: false }]);
    expect(savedPoster).not.toHaveBeenCalled();
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
  });

  it('keeps a frame read across an off and on again', async () => {
    const url = 'https://example.com/again.mp4';
    persistPosition(url, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    await toggleLinkPosters(); // off while it reads (none is started while they are off)
    await toggleLinkPosters(); // and on again before it lands
    land(new ArrayBuffer(64));
    await reading;
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
  });
});

describe('a poster decoded for the start screen', () => {
  // With the entry's id the host files the frame as the entry's saved poster and remembers a file
  // that gives none, so the next launch reads one file per card instead of opening the video.
  it('is asked for under its entry, large card and small', async () => {
    persistPosition('/films/decoded.mkv', 30, 600);
    existing.mockImplementationOnce(async (args: { paths: string[] }) => args.paths.map(() => true));
    await loadRecent();
    const id = history.recent[0].id;
    framePoster.mockClear();
    wideFramePoster.mockClear();
    await wantPosters([{ id, width: 640, wide: true }]);
    expect(wideFramePoster).toHaveBeenCalledWith({ path: '/films/decoded.mkv', pos: 30, width: 640, id });
    // The large card's decode failed: the small one is asked under the same entry.
    expect(framePoster).toHaveBeenCalledWith({ path: '/films/decoded.mkv', pos: 30, id });
  });

  it('is not decoded small once the list was cleared during the large decode', async () => {
    persistPosition('/films/cleared.mkv', 30, 600);
    existing.mockImplementationOnce(async (args: { paths: string[] }) => args.paths.map(() => true));
    await loadRecent();
    const id = history.recent[0].id;
    framePoster.mockClear();
    let fail!: (e: Error) => void;
    wideFramePoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((_, reject) => (fail = reject)));
    const reading = wantPosters([{ id, width: 640, wide: true }]);
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
    clearRecent();
    fail(new Error('no frame'));
    await reading;
    expect(framePoster).not.toHaveBeenCalled();
  });

  it('is forgotten with every entry a clear of the list removes, and kept with what "Recently watched" holds', async () => {
    persistPosition('/films/a.mkv', 30, 600);
    rememberUpNext('/films/a.mkv', '/films/b.mkv');
    await loadRecent();
    const next = history.recent.find((r) => r.path === '/films/b.mkv')!.id;
    posterForgotten.mockClear();
    clearRecent();
    // Forgotten as one removed entry's is, which refuses a poster still being decoded for it. The
    // file played is in "Recently watched" too, and its card there keeps the picture.
    expect(posterForgotten.mock.calls.map(([arg]) => arg.id)).toEqual([next]);
  });

  it('is forgotten with a card that was there for its pin alone, and kept with one that has a position', async () => {
    persistPosition('/films/b.mkv', 30, 1000);
    rememberUpNext('/films/x.mkv', '/films/a.mkv');
    await loadRecent();
    setPinned(history.recent, true);
    await loadRecent();
    const pinOnly = history.recent.find((r) => r.path === '/films/a.mkv')!.id;
    // The next file goes, and the pin is all that held it.
    localStorage.removeItem('frameplayer.upnext');
    await loadRecent();
    posterForgotten.mockClear();
    setPinned(history.recent, false);
    expect(history.recent.map((r) => r.path)).toEqual(['/films/b.mkv']);
    expect(posterForgotten.mock.calls.map(([arg]) => arg.id)).toEqual([pinOnly]);
  });

  it('is kept with a finished card that leaves "continue watching" for "Recently watched"', async () => {
    persistPosition('/films/a.mkv', 30, 1000);
    await loadRecent();
    setPinned(history.recent, true);
    persistPosition('/films/a.mkv', 990, 1000);
    await loadRecent();
    posterForgotten.mockClear();
    setPinned(history.recent, false);
    expect(history.recent.find((r) => r.path === '/films/a.mkv')).toMatchObject({ seenOnly: true, done: true });
    expect(posterForgotten).not.toHaveBeenCalled();
  });
});

describe('a poster read when its folder is excluded', () => {
  it('is not put on the card the list is about to drop', async () => {
    persistPosition('/Private/film.mkv', 30, 600);
    existing.mockImplementationOnce(async (args: { paths: string[] }) => args.paths.map(() => true));
    await loadRecent();
    const id = history.recent[0].id;
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    history.prefs = { ...history.prefs, excluded: ['/Private'] };
    land(new ArrayBuffer(64));
    await reading;
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
  });
});

describe('a poster read when the history is cleared', () => {
  it('is not put on a card while the clear is still under way', async () => {
    const url = 'https://example.com/cleared.mp4';
    persistPosition(url, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    // The native clear is still deleting thumbnails: the card is on the list until it ends.
    let cleared!: () => void;
    thumbCacheCleared.mockImplementationOnce(() => new Promise<void>((resolve) => (cleared = resolve)));
    const clearing = clearHistory();
    land(new ArrayBuffer(64));
    await reading;
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
    cleared();
    await clearing;
  });

  it('starts and shows no read while the clear is still under way', async () => {
    const url = 'https://example.com/during.mp4';
    persistPosition(url, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    let cleared!: () => void;
    thumbCacheCleared.mockImplementationOnce(() => new Promise<void>((resolve) => (cleared = resolve)));
    const clearing = clearHistory();
    // A width change on the start screen, whose cards are still the old ones.
    savedPoster.mockClear();
    await wantPosters([{ id, width: 512, wide: false }]);
    expect(savedPoster).not.toHaveBeenCalled();
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
    cleared();
    await clearing;
  });
});

describe('a torrent poster read when a folder is excluded', () => {
  it('is dropped, as its card does not carry the file the poster was filed under', async () => {
    const HASH = '78bcf88ca2dca689d8e0ac2551b7a38e9a404773';
    persistPosition(`http://127.0.0.1:51234/t/${HASH}/0/ep0.mkv`, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    // The download is under the folder; the card's own id and URL are not.
    await addExcludedFolder();
    land(new ArrayBuffer(64));
    await reading;
    const card = history.recent.find((r) => r.id === id);
    expect(card).toBeDefined();
    expect(card?.poster ?? null).toBeNull();
  });

  it('is asked again when it lands after the list was read again', async () => {
    const HASH = '0123456789abcdef0123456789abcdef01234567';
    persistPosition(`http://127.0.0.1:51234/t/${HASH}/1/ep1.mkv`, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    let land!: (buf: ArrayBuffer) => void;
    savedPoster.mockImplementationOnce(() => new Promise<ArrayBuffer>((resolve) => (land = resolve)));
    const reading = wantPosters([{ id, width: 384, wide: false }]);
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    await addExcludedFolder();
    // The list is read again and the screen asks while the old read still holds its place.
    await loadRecent();
    await wantPosters([{ id, width: 384, wide: false }]);
    savedPoster.mockClear();
    savedPoster.mockImplementationOnce(async () => new ArrayBuffer(64));
    land(new ArrayBuffer(64));
    await reading;
    await vi.waitFor(() => expect(history.recent.find((r) => r.id === id)?.poster).toBeTruthy());
    expect(savedPoster).toHaveBeenCalledTimes(1);
  });

  it('is not renewed from the screen while the purge runs; the card asks once it is over', async () => {
    const HASH = '89abcdef0123456789abcdef0123456789abcdef';
    persistPosition(`http://127.0.0.1:51234/t/${HASH}/2/ep2.mkv`, 30, 600);
    await loadRecent();
    const id = history.recent[0].id;
    await wantPosters([{ id, width: 384, wide: false }]); // the card has asked, and has no picture
    let purged!: () => void;
    thumbsForgotten.mockImplementationOnce(() => new Promise<number>((resolve) => (purged = () => resolve(0))));
    const excluding = addExcludedFolder();
    await vi.waitFor(() => expect(purged).toBeTypeOf('function'));
    // A capture filed before the exclusion is handled while the purge deletes it.
    savedPoster.mockClear();
    savedPoster.mockImplementationOnce(async () => new ArrayBuffer(64));
    await posterRenewed(id);
    expect(savedPoster).not.toHaveBeenCalled();
    savedPoster.mockReset();
    savedPoster.mockImplementation(async () => {
      throw new Error('no saved poster');
    });
    purged();
    await excluding;
    // Asked again once the purge is over, of what is left on disk: nothing here.
    await vi.waitFor(() => expect(savedPoster).toHaveBeenCalledTimes(1));
    expect(history.recent.find((r) => r.id === id)?.poster ?? null).toBeNull();
  });
});

