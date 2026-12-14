/**
 * Undo against the player: what mpv and the room are told, and which film comes back where. mpv is
 * a list of files that open as soon as they are asked for.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
const props: Record<string, unknown> = { pause: false };
/// Files that are not on the disk any more.
const gone = new Set<string>();
/// What a `loadfile` does, put in by the test once the modules are up.
let load: (path: string) => void = () => {};

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  init: vi.fn(async () => undefined),
  libmpvLoadError: vi.fn(async () => null),
  mpvLogPath: vi.fn(async () => null),
  mpvShaderCacheDir: vi.fn(async () => null),
  mpvWid: vi.fn(async () => null),
  userMpvConf: vi.fn(async () => ({ path: '', options: [] })),
  observeProperties: vi.fn(() => () => {}),
  listenEvents: vi.fn(() => () => {}),
  command: vi.fn(async (name: string, args: unknown[] = []) => {
    sent.push(`${name} ${args.join(' ')}`.trim());
    if (name === 'loadfile' && args.length === 1) load(String(args[0]));
  }),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async (name: string, value: unknown) => {
    props[name] = value;
    if (name === 'pause') player.paused = value === true;
    if (name === 'start') sent.push(`start ${value}`);
  }),
}));
vi.mock('$host/files', async (orig) => ({
  ...(await orig<typeof import('$host/files')>()),
  pathsExist: vi.fn(async ({ paths }: { paths: string[] }) => paths.map((p) => !gone.has(p))),
  folderEntries: vi.fn(async () => []),
  setPrivatePaths: vi.fn(async () => undefined),
}));
// Its module imports the window component, which has no stand-in here.
vi.mock('$host/settings-window', () => ({
  HostWindow: null,
  FULLSCREEN_TAKES_SETTINGS: true,
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
  windowRaise: () => false,
  windowToFront: () => false,
}));
// The curtain waits for a picture; there is none here.
vi.mock('./curtain.svelte', async (orig) => ({
  ...(await orig<typeof import('./curtain.svelte')>()),
  raiseCurtain: vi.fn(async () => undefined),
}));
/// The torrents the session finds, by what it is given; anything else fails.
const swarm = new Map<string, unknown>();
const added: string[] = [];
vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  netInterfaces: vi.fn(async () => []),
  torrentAdd: vi.fn(async ({ source }: { source: string }) => {
    added.push(source);
    const hash = source.match(/btih:([0-9a-f]{40})/)?.[1] ?? '';
    if (!swarm.has(hash)) throw new Error('no peers');
    return swarm.get(hash);
  }),
}));
const published: number[] = [];
const room = { shared: false, mayDrive: true };
vi.mock('./sync/wire.svelte', async (orig) => {
  const real = await orig<typeof import('./sync/wire.svelte')>();
  return {
    ...real,
    wire: new Proxy(real.wire, {
      get: (w, k) => (k === 'shared' || k === 'mayDrive' ? room[k] : Reflect.get(w, k, w)),
    }),
    publishState: (_paused: boolean, position: number) => void published.push(position),
  };
});

import { playerHooks } from './bridge.svelte';
import { cast } from './cast/state.svelte';
import { clearRecent, forgetRecent } from './history.svelte';
import { setLocale } from './i18n.svelte';
import { osd } from './osd.svelte';
import { jumpToChapter, seekBy, seekFraction, seekToTime } from './playback.svelte';
import { beginOpen, initPlayer, loadFiles, player } from './player.svelte';
import { endScrub, issueSeek, scrubBy } from './seek.svelte';
import { redo, undo } from './undo';
import { notTheViewers, noteFilmUp, undoStack } from './undo-log';

initPlayer(playerHooks);
setLocale('en');

const A = '/films/a.mkv';
const B = '/films/b.mkv';
const seeks = () => sent.filter((s) => s.startsWith('seek '));
/** The last seek has landed. */
const land = (pos: number) => {
  player.timePos = pos;
  sent.length = 0;
};
/** The film undo asked for has been handed over and come up. */
const settle = () => vi.advanceTimersByTimeAsync(300);

/** Both what mpv holds and its mirror: the player reads it again every second. */
function pause(on: boolean) {
  props.pause = on;
  player.paused = on;
}

function up(path: string, pos = 0) {
  player.filePath = path;
  player.filename = path.split('/').pop()!;
  player.duration = 3600;
  player.timePos = pos;
  player.eofReached = false;
  player.mediaTitle = null;
  noteFilmUp();
  playerHooks.fileLoaded?.();
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  gone.clear();
  published.length = 0;
  room.shared = false;
  room.mayDrive = true;
  load = (path) => up(path, Number(props.start) || 0);
  undoStack.clear();
  up(A, 100);
  pause(false);
  await vi.advanceTimersByTimeAsync(5000);
  player.timePos = 100;
  undoStack.clear();
  sent.length = 0;
});

describe('undoing a seek', () => {
  it('goes back exactly, and forward to where undo was pressed', () => {
    seekFraction(50);
    land(1800);
    player.timePos = 1830;
    undo();
    expect(seeks()).toEqual(['seek 100 absolute+exact']);
    expect(osd()?.text).toBe('Back to 1:40');
    land(100);
    redo();
    expect(Number(seeks()[0].split(' ')[1])).toBeCloseTo(1830, 0);
  });

  it('takes a run of presses as one, counted from before it whatever mpv has reported', () => {
    seekBy(5);
    seekBy(5);
    // A different gesture before the first has landed: it began where the arrows were going.
    seekFraction(50);
    land(1800);
    undo();
    expect(seeks()).toEqual(['seek 110 absolute+exact']);
    land(110);
    undo();
    expect(seeks()).toEqual(['seek 100 absolute+exact']);
  });

  it('counts two quick presses of the key from each other, not from a stale mirror', () => {
    seekFraction(50);
    land(1800);
    vi.advanceTimersByTime(2000);
    seekFraction(75);
    land(2700);
    undo();
    undo();
    expect(seeks()).toEqual(['seek 1800 absolute+exact', 'seek 100 absolute+exact']);
    redo();
    expect(seeks().at(-1)).toBe('seek 1800 absolute+exact');
  });

  it('takes a scrub back to its beginning, one still going included', () => {
    scrubBy(30);
    player.timePos = 130;
    scrubBy(30);
    undo();
    expect(seeks().at(-1)).toBe('seek 100 absolute+exact');
    endScrub();
    undo();
    expect(osd()?.text).toBe('Nothing to undo');
  });

  it('knows a chapter and a skip, and not a seek nobody made', () => {
    player.chapters = [{ index: 0, title: 'One', time: 900 }];
    jumpToChapter(player.chapters[0]);
    land(900);
    vi.advanceTimersByTime(2000);
    seekToTime(990);
    land(990);
    void issueSeek(2000, true);
    land(2000);
    undo();
    expect(seeks()).toEqual(['seek 900 absolute+exact']);
    land(900);
    undo();
    expect(seeks()).toEqual(['seek 100 absolute+exact']);
  });

  it('says there is nothing, and leaves another file alone', () => {
    undo();
    expect(osd()?.text).toBe('Nothing to undo');
    redo();
    expect(osd()?.text).toBe('Nothing to redo');
    seekFraction(50);
    // The queue moved on.
    up(B, 3);
    sent.length = 0;
    undo();
    expect(seeks()).toEqual([]);
    up(A, 5);
    undo();
    expect(seeks()).toEqual(['seek 100 absolute+exact']);
  });

  it('tells the room once, and is refused where only the host drives', () => {
    room.shared = true;
    seekFraction(50);
    land(1800);
    published.length = 0;
    undo();
    expect(published).toEqual([100]);
    land(100);
    room.mayDrive = false;
    redo();
    expect(seeks()).toEqual([]);
    expect(undoStack.size.future).toBe(1);
  });

  it('drives the television', () => {
    seekFraction(50);
    land(1800);
    cast.active = true;
    cast.state = 'playing';
    cast.time = 1800;
    cast.duration = 3600;
    try {
      expect(cast.remote).toBe(true);
      undo();
      expect(cast.time).toBe(100);
      expect(seeks()).toEqual([]);
    } finally {
      cast.active = false;
      cast.state = 'idle';
    }
  });
});

describe('undoing another film opened', () => {
  it('brings the film back where and as it was left, and the other one again', async () => {
    player.timePos = 1234;
    pause(true);
    await loadFiles([B]);
    await settle();
    expect(player.filePath).toBe(B);
    player.timePos = 42;
    sent.length = 0;
    undo();
    await settle();
    expect(player.filePath).toBe(A);
    expect(sent).toContain('start 1234');
    expect(player.paused).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    sent.length = 0;
    redo();
    await settle();
    expect(player.filePath).toBe(B);
    const start = Number(sent.find((s) => s.startsWith('start 4'))?.split(' ')[1]);
    expect(start).toBeGreaterThanOrEqual(42);
    expect(start).toBeLessThan(45);
    expect(player.paused).toBe(false);
  });

  it('writes nothing to the history, and keeps the place from any other film', async () => {
    await loadFiles([B]);
    await settle();
    undo();
    // Overtaken before it was handed over.
    const C = '/films/c.mkv';
    await loadFiles([C]);
    await settle();
    expect(player.filePath).toBe(C);
    expect(sent.filter((s) => s.startsWith('start ')).at(-1)).toBe('start none');
    expect(localStorage.getItem('frameplayer.links')).toBeNull();
  });

  it('says a file is gone, leaves the film playing and goes on to what came before', async () => {
    seekFraction(50);
    land(1800);
    await loadFiles([B]);
    await settle();
    await loadFiles(['/films/c.mkv']);
    await settle();
    gone.add(B);
    sent.length = 0;
    undo();
    await settle();
    expect(player.filePath).toBe('/films/c.mkv');
    expect(sent.filter((s) => s.startsWith('loadfile'))).toEqual([]);
    expect(osd()?.sub).toBe('File not found');
    undo();
    await settle();
    expect(player.filePath).toBe(A);
  });

  it('goes back from a film that never came up', async () => {
    load = () => {
      player.filePath = null;
      player.filename = null;
    };
    await loadFiles([B]);
    load = (path) => up(path);
    sent.length = 0;
    undo();
    await settle();
    expect(player.filePath).toBe(A);
    expect(Number(sent.find((s) => s.startsWith('start 1'))?.split(' ')[1])).toBeCloseTo(100, -1);
  });

  it('does not take back what the room opened, nor a film opened from the start screen', async () => {
    const run = beginOpen();
    notTheViewers(run);
    await loadFiles([B], run);
    await settle();
    expect(undoStack.size.past).toBe(0);
    player.filePath = null;
    player.filename = null;
    await loadFiles([A]);
    await settle();
    expect(undoStack.size.past).toBe(0);
  });

  it('forgets with the history', async () => {
    await loadFiles([B]);
    await settle();
    forgetRecent(A);
    expect(undoStack.size.past).toBe(0);
    seekFraction(50);
    expect(undoStack.size.past).toBe(1);
    clearRecent();
    expect(undoStack.size.past).toBe(0);
  });

  describe('from a torrent', () => {
    const HASH = 'a'.repeat(40);
    const URL = `http://127.0.0.1:1/t/${HASH}/0/film.mkv`;
    const info = {
      info_hash: HASH,
      name: 'Film',
      trackers: [],
      files: [{ index: 0, name: 'film.mkv', path: 'film.mkv', size: 1, url: URL }],
    };

    beforeEach(async () => {
      added.length = 0;
      swarm.clear();
      swarm.set(HASH, info);
      const { torrent } = await import('./torrent.svelte');
      torrent.info = info as unknown as typeof torrent.info;
      up(URL, 700);
      player.timePos = 700;
      await loadFiles([B]);
      await settle();
      // Closed with the film, and never written down: the history holds nothing to find it by.
      torrent.info = null;
      localStorage.clear();
      sent.length = 0;
    });

    it('finds it again without the history, and writes nothing there', async () => {
      undo();
      await settle();
      expect(added).toHaveLength(1);
      expect(player.filePath).toBe(URL);
      expect(sent).toContain('start 700');
      expect(JSON.stringify({ ...localStorage })).not.toContain(HASH);
    });

    it('leaves the film playing when nobody has it', async () => {
      swarm.clear();
      undo();
      await settle();
      expect(player.filePath).toBe(B);
      expect(sent.filter((s) => s.startsWith('loadfile'))).toEqual([]);
      expect(undoStack.size.past).toBe(0);
      // Nor does its place wait for the next film.
      await loadFiles(['/films/c.mkv']);
      expect(sent.filter((s) => s.startsWith('start '))).not.toContain('start 700');
    });
  });

  it('gives back a queue that was chosen', async () => {
    const { playlist } = await import('./playlist.svelte');
    await loadFiles([A, B]);
    await settle();
    playlist.entries = [A, B].map((path, index) => ({ index, path, title: path, named: false }));
    await loadFiles(['/films/c.mkv']);
    await settle();
    sent.length = 0;
    undo();
    await settle();
    expect(sent.filter((s) => s.startsWith('loadfile'))).toEqual([`loadfile ${A}`, `loadfile ${B} append`]);
  });
});
