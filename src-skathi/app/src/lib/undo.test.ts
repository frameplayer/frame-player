/**
 * Undo against the player: what mpv and the room are told, and which film comes back where. mpv is
 * a list of files that open as soon as they are asked for.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
const props: Record<string, unknown> = { pause: false };
/// Files that are not on the disk any more.
const gone = new Set<string>();
/// How long the disk takes to say so, ms.
let slowDisk = 0;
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
    // A plugin's film goes with its own options, in `replace` mode.
    if (name === 'loadfile' && (args.length === 1 || args[1] === 'replace')) load(String(args[0]));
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
  pathsExist: vi.fn(async ({ paths }: { paths: string[] }) => {
    if (slowDisk) await new Promise((r) => setTimeout(r, slowDisk));
    return paths.map((p) => !gone.has(p));
  }),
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

import { onBeforeClose } from './before-close';
import { playerHooks } from './bridge.svelte';
import { cast } from './cast/state.svelte';
import { clearRecent, forgetRecent } from './history.svelte';
import { setLocale } from './i18n.svelte';
import { osd } from './osd.svelte';
import { jumpToChapter, seekBy, seekFraction, seekToTime, stepChapter } from './playback.svelte';
import { beginOpen, initPlayer, loadFiles, player } from './player.svelte';
import { endScrub, issueSeek, onSeekCancel, onSeekDown, onSeekMove, scrubBy, seek } from './seek.svelte';
import { playlist, queueChosen, queueTorrent } from './playlist.svelte';
import { redo, undo } from './undo';
import { sourceId } from './source';
import { addPluginSource, addressOfOpening, pluginRef, setPluginOpener, type PluginSource, type RefOpened } from './plugins/sources';
import type { Attempt } from './latest';
import { notTheViewers, noteFilmFailed, noteFilmLeaving, noteFilmOpened, noteFilmUp, undoForgets, undoStack } from './undo-log';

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

/** The seekbar, 100 px of it, and the pointer at `x` on it. */
const bar = {
  setPointerCapture() {},
  releasePointerCapture() {},
  matches: () => false,
  querySelector: () => null,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 10, right: 100, bottom: 10 }),
};
const at = (clientX: number) => ({ clientX, clientY: 5, pointerId: 1, button: 0, currentTarget: bar }) as unknown as PointerEvent;

beforeEach(async () => {
  vi.useFakeTimers();
  seek.wrapEl = null;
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

  it('writes down where a press in an A–B loop went, the mirror still behind', () => {
    player.loopA = 10;
    player.loopB = 20;
    player.timePos = 19;
    seekBy(5);
    seekBy(3);
    player.loopA = player.loopB = null;
    // The second goes on from where the first one is taking the film.
    expect(seeks()).toEqual(['seek 14 absolute+exact', 'seek 3 relative+exact']);
    land(17);
    undo();
    expect(seeks()).toEqual(['seek 19 absolute+exact']);
  });

  it('takes back a cancelled drag whose preview landed after it', async () => {
    seek.wrapEl = bar as unknown as HTMLElement;
    onSeekDown(at(50));
    onSeekMove(at(60));
    onSeekCancel();
    // Its place in the list is where it was cancelled: a seek made before the preview lands is newer.
    expect(undoStack.size.past).toBe(1);
    vi.advanceTimersByTime(100);
    seekToTime(3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(undoStack.size.past).toBe(2);
    land(3000);
    undo();
    const preview = Number(seeks().at(-1)!.split(' ')[1]);
    expect(preview).toBeGreaterThan(1000);
    expect(preview).toBeLessThan(2500);
    land(preview);
    undo();
    expect(Number(seeks().at(-1)!.split(' ')[1])).toBeCloseTo(100, 0);
  });

  it('forgets where a gesture began when the history is cleared under it', async () => {
    seek.wrapEl = bar as unknown as HTMLElement;
    onSeekDown(at(50));
    onSeekMove(at(60));
    clearRecent();
    onSeekCancel();
    await vi.advanceTimersByTimeAsync(3000);
    scrubBy(10);
    undoForgets((id) => id === sourceId(A));
    endScrub();
    expect(undoStack.size.past).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);
    seekToTime(3000);
    expect(undoStack.size.past).toBe(1);
  });

  it('keeps out of a cast queue that is between two films', () => {
    seekFraction(50);
    cast.state = 'playing';
    cast.active = true;
    cast.following = 1;
    sent.length = 0;
    seekToTime(1000);
    // The chapters are the next film's, the television has the last one.
    cast.time = 500;
    player.chapters = [{ index: 0, title: 'One', time: 900 }];
    jumpToChapter(player.chapters[0]);
    stepChapter(1);
    expect(cast.time).toBe(500);
    undo();
    player.chapters = [];
    cast.following = 0;
    cast.active = false;
    expect(undoStack.size).toEqual({ past: 1, future: 0 });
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

  it('forgets a film on its way into the list, and one kept in the queue of another', async () => {
    const run = beginOpen();
    noteFilmLeaving(run);
    clearRecent();
    noteFilmOpened([B], run);
    expect(undoStack.size.past).toBe(0);

    playlist.entries = [B, A].map((path, index) => ({ index, path, title: path, named: false }));
    undoStack.film(
      { id: B, path: B, title: 'b', pos: 1, dur: 10, paused: false, queue: [B, A], magnet: null, announcement: false },
      { id: 'c', path: 'c', title: 'c', pos: 1, dur: 10, paused: false, queue: null, magnet: null, announcement: false },
    );
    undoForgets((id) => id === sourceId(A));
    expect(undoStack.films()[0].queue).toEqual([B]);
  });

  it('keeps the newer of two opens', async () => {
    const first = loadFiles([B]);
    const second = loadFiles(['/films/c.mkv']);
    await Promise.all([first, second]);
    await settle();
    expect(undoStack.films().map((f) => f.path)).toEqual([A, '/films/c.mkv']);
  });

  it('leaves the film it replaced a redo away when mpv cannot open the one before', async () => {
    await loadFiles([B]);
    await settle();
    player.timePos = 40;
    load = () => {
      player.filePath = null;
      player.filename = null;
      noteFilmFailed();
    };
    undo();
    await settle();
    load = (path) => up(path, Number(props.start) || 0);
    redo();
    await settle();
    expect(player.filePath).toBe(B);
    expect(player.timePos).toBeCloseTo(40, 0);
  });

  it('keeps its place from the same film opened by hand meanwhile', async () => {
    await loadFiles([B]);
    await settle();
    localStorage.clear();
    sent.length = 0;
    // Undo is still looking for the file when the other open has it up.
    slowDisk = 200;
    undo();
    await loadFiles([A]);
    slowDisk = 0;
    await settle();
    expect(player.filePath).toBe(A);
    expect(sent).not.toContain('start 100');
  });

  it('opens a film from its beginning when the history is cleared on its way', async () => {
    await loadFiles([B]);
    await settle();
    sent.length = 0;
    undo();
    clearRecent();
    await settle();
    expect(player.filePath).toBe(A);
    expect(sent).not.toContain('start 100');
    expect(undoStack.size).toEqual({ past: 0, future: 0 });
  });

  it('takes the place back from mpv when the history is cleared before the load goes out', async () => {
    await loadFiles([B]);
    await settle();
    sent.length = 0;
    const real = playerHooks.beforeLoad!;
    playerHooks.beforeLoad = async (path, run) => {
      await real(path, run);
      clearRecent();
    };
    undo();
    await settle();
    playerHooks.beforeLoad = real;
    expect(player.filePath).toBe(A);
    expect(sent).toContain('start 100');
    const load = sent.findIndex((s) => s.startsWith('loadfile'));
    expect(sent.slice(0, load).filter((s) => s.startsWith('start ')).at(-1)).toBe('start none');
    expect(player.timePos).toBe(0);
    expect(seek.settling).toBe(false);
  });

  it('keeps its place from an older open that was waiting for the television', async () => {
    await loadFiles([B]);
    await settle();
    localStorage.clear();
    sent.length = 0;
    let stopped = () => {};
    const handback = await import('./cast/handback');
    const end = vi.spyOn(handback, 'endCast').mockImplementation(async () => {
      cast.active = false;
      await new Promise<void>((done) => (stopped = done));
    });
    cast.active = true;
    slowDisk = 50;
    const older = loadFiles([A]);
    await vi.advanceTimersByTimeAsync(0);
    expect(end).toHaveBeenCalled();
    undo();
    stopped();
    await older;
    await settle();
    slowDisk = 0;
    end.mockRestore();
    expect(player.filePath).toBe(A);
    expect(sent).toContain('start 100');
  });

  it('asks nothing of the page for an open overtaken while the poster was taken', async () => {
    const waits: (() => void)[] = [];
    let holds = true;
    onBeforeClose(() => (holds ? new Promise<void>((done) => waits.push(done)) : Promise.resolve()));
    const seen: string[] = [];
    const real = playerHooks.beforeLoad!;
    playerHooks.beforeLoad = (path, run) => (seen.push(path), real(path, run));
    try {
      const older = loadFiles([B]);
      await vi.advanceTimersByTimeAsync(0);
      const newer = loadFiles(['/films/c.mkv']);
      await vi.advanceTimersByTimeAsync(0);
      expect(waits).toHaveLength(2);
      waits[1]();
      waits[0]();
      await settle();
      await Promise.all([older, newer]);
      expect(seen).toEqual(['/films/c.mkv']);
    } finally {
      playerHooks.beforeLoad = real;
      holds = false;
    }
  });

  it('keeps no place and no pause for a film mpv could not open', async () => {
    pause(true);
    await loadFiles([B]);
    await settle();
    pause(false);
    load = () => {
      player.filePath = null;
      player.filename = null;
      playerHooks.loadFailed?.();
    };
    undo();
    await settle();
    load = (path) => up(path, Number(props.start) || 0);
    localStorage.clear();
    pause(false);
    sent.length = 0;
    await loadFiles([A]);
    await settle();
    expect(sent).not.toContain('start 100');
    expect(props.pause).toBe(false);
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
      const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!));
      expect(stored.join('\n')).not.toContain(HASH);
    });

    it('finds one again that was left before it came up', async () => {
      const { torrent } = await import('./torrent.svelte');
      torrent.info = info as unknown as typeof torrent.info;
      load = () => {
        player.filePath = null;
        player.filename = null;
      };
      await loadFiles([URL]);
      torrent.info = null;
      expect(undoStack.films().at(-1)?.magnet).toContain(HASH);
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

  describe('from a plugin', () => {
    const FILM = { plugin: 'org.example.shelf', source: '', key: '7' };
    const REF = pluginRef(FILM);
    /** An opening of the plugin's: an address of its own, for this one time. */
    const opening = (): string => {
      const url = addressOfOpening('https://media.example.org/films/7.mkv?key=s3cret');
      const source: PluginSource = { ...FILM, group: '', url, title: 'Seven', session: 1, options: '', start: { pos: 0, dur: 0, resumed: false }, audio: null, subtitle: null };
      addPluginSource(source);
      return url;
    };
    let first: string;
    let asked: [string, Attempt | undefined][];
    /** What the plugin does when it is asked to play a reference: open a new address, or refuse. */
    let plugin: (run: Attempt | undefined) => Promise<RefOpened>;

    beforeEach(async () => {
      asked = [];
      plugin = async (run) => {
        // As `player.open` does: the load is gated on the plugin staying on, a run narrower than the one it was given.
        const gated: Attempt = { of: run, get stale() { return !!run?.stale; } };
        return (await loadFiles([opening()], gated)) ? 'opened' : 'overtaken';
      };
      setPluginOpener((ref, run) => {
        asked.push([ref, run]);
        return plugin(run);
      });
      first = opening();
      await loadFiles([first]);
      await settle();
      player.timePos = 900;
      await loadFiles([B]);
      await settle();
      sent.length = 0;
    });

    it('keeps the reference, never the address the plugin gave for that one opening', () => {
      const films = undoStack.films();
      expect(films.map((f) => f.path)).toContain(REF);
      expect(JSON.stringify(films)).not.toContain('s3cret');
    });

    it('asks the plugin to open it again, at a new address, where it was left', async () => {
      undo();
      await settle();
      expect(asked.map(([ref]) => ref)).toEqual([REF]);
      expect(sent.some((s) => s.includes(first))).toBe(false);
      expect(player.filePath).not.toBe(first);
      expect(player.filePath).toContain('#fp-film-');
      expect(sent).toContain('start 900');
      // The entry moved with it: the film it replaced is a redo away.
      await vi.advanceTimersByTimeAsync(6000);
      redo();
      await settle();
      expect(player.filePath).toBe(B);
    });

    it('opens nothing when the plugin is off or refuses, and goes on to what came before', async () => {
      plugin = async () => 'failed';
      undo();
      await settle();
      expect(asked).toHaveLength(1);
      expect(player.filePath).toBe(B);
      expect(sent.filter((s) => s.startsWith('loadfile'))).toEqual([]);
      // Out of the way: the next press reaches the film before it.
      undo();
      await settle();
      expect(player.filePath).toBe(A);
    });
  });

  it('gives back a queue that was chosen', async () => {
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

  it('gives back the whole of a long one, and stops once another open has the list', async () => {
    const many = Array.from({ length: 301 }, (_, i) => `/films/${i}.mkv`);
    await queueChosen(many, many[0], beginOpen());
    expect(sent.filter((s) => s.endsWith(' append'))).toHaveLength(300);
    sent.length = 0;
    const run = beginOpen();
    const queueing = queueChosen(many, many[0], run);
    beginOpen();
    await queueing;
    expect(sent.filter((s) => s.endsWith(' append')).length).toBeLessThan(3);
    // A torrent's season as well.
    sent.length = 0;
    const season = beginOpen();
    const files = many.map((path) => ({ path, url: path }));
    const filling = queueTorrent(files, many[0], season);
    beginOpen();
    await filling;
    expect(sent.filter((s) => s.endsWith(' append')).length).toBeLessThan(3);
  });
});
