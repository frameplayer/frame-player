/**
 * A queue of files, links and torrents, with mpv as a list that goes on by itself when an entry fails, as the real one
 * does (forward only, and idle past its last entry).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mpv = vi.hoisted(() => ({ list: [] as string[], at: -1, opening: false, dead: new Set<string>(), gone: new Set<string>(), given: [] as string[], tried: [] as string[], refuse: '', up: (_: string) => {}, failed: (_: string) => {}, sync: () => {} }));
const swarm = vi.hoisted(() => ({ files: {} as Record<string, string[]>, asked: [] as string[], port: 5000, held: {} as Record<string, Promise<void>> }));
const trash = vi.hoisted(() => ({ calls: [] as { path: string; playing: string | null }[] }));

/** mpv opens the entry it stands at, or goes on from it. */
function run() {
  while (mpv.at >= 0 && mpv.at < mpv.list.length) {
    const path = mpv.list[mpv.at];
    mpv.tried.push(path);
    mpv.sync();
    if (!mpv.dead.has(path) && !path.startsWith('queued:')) return mpv.up(path);
    mpv.failed(path);
    mpv.at++;
  }
  mpv.at = -1;
  mpv.sync();
}

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: string[] = []) => {
    const [a, b, c] = args;
    if (name === 'loadfile' && a === mpv.refuse) throw new Error('refused');
    if (name === 'loadfile') mpv.given.push(a);
    if (name === 'loadfile' && b === 'append') mpv.list.push(a);
    else if (name === 'loadfile' && b === 'insert-at') {
      mpv.list.splice(Number(c), 0, a);
      if (Number(c) <= mpv.at) mpv.at++;
    } else if (name === 'playlist-clear') {
      mpv.list = [mpv.list[mpv.at]];
      mpv.at = 0;
    } else if (name === 'playlist-remove') {
      const at = a === 'current' ? mpv.at : Number(a);
      mpv.list.splice(at, 1);
      if (at < mpv.at) mpv.at--;
      // The playing one taken out: the one after it is opened, or mpv idles.
      else if (at === mpv.at) run();
    } else if (name === 'playlist-play-index' || name === 'playlist-next' || name === 'playlist-prev') {
      mpv.at = name === 'playlist-play-index' ? Number(a) : mpv.at + (name === 'playlist-next' ? 1 : -1);
      run();
    }
    mpv.sync();
  }),
  getProperty: vi.fn(async (name: string) => {
    if (name === 'idle-active') return mpv.at < 0;
    if (name === 'path') return mpv.list[mpv.at] ?? null;
    if (name === 'seekable') {
      if (mpv.opening) throw new Error('unavailable');
      return true;
    }
    if (name === 'playlist/count' || name === 'playlist-count') return mpv.list.length;
    const at = /^playlist\/(\d+)\/filename$/.exec(name);
    return at ? (mpv.list[Number(at[1])] ?? null) : null;
  }),
  setProperty: vi.fn(async () => {}),
}));
vi.mock('$host/files', async (orig) => ({
  ...(await orig<typeof import('$host/files')>()),
  pathsExist: vi.fn(async ({ paths }: { paths: string[] }) => paths.map((p) => !mpv.gone.has(p))),
  trashFile: vi.fn(async ({ path }: { path: string }) => void trash.calls.push({ path, playing: mpv.list[mpv.at] ?? null })),
}));
vi.mock('$lib/player.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/player.svelte')>()),
  loadFiles: vi.fn(async ([path]: string[], claim: { stale: boolean }) => {
    if (claim.stale) return false;
    noteFilmLeaving(claim as Attempt);
    queueOpening();
    forgetFolder(false, claim as Attempt);
    opening.attempting = path;
    await prepareResume(path, claim as Attempt);
    noteFilmOpened([path], claim as Attempt);
    mpv.given.push(path);
    mpv.list = [path];
    mpv.at = 0;
    run();
    return true;
  }),
}));
vi.mock('$lib/torrent/session', async (orig) => ({
  ...(await orig<typeof import('$lib/torrent/session')>()),
  addTorrent: vi.fn(async (source: string, opts: { claim?: { stale: boolean } }) => {
    swarm.asked.push(source);
    const hash = /btih:([0-9a-f]{40})/.exec(source)?.[1] ?? 'c'.repeat(40);
    await (swarm.held[hash] ?? Promise.resolve());
    if (opts.claim?.stale) throw new Error('superseded');
    const files = swarm.files[hash];
    if (!files) throw new Error('resolve_timeout');
    return { info_hash: hash, name: 'A torrent', trackers: [], files: files.map((path, index) => ({ index, path, size: 1, url: `http://127.0.0.1:${swarm.port}/t/${hash}/${index}/${path}` })) };
  }),
}));
const osd = vi.hoisted(() => ({ said: [] as string[] }));
vi.mock('$lib/osd.svelte', async (orig) => ({ ...(await orig<typeof import('$lib/osd.svelte')>()), showOsd: (text: string) => osd.said.push(text) }));

import { moveInQueue, neighbor, playEntry, playlist, removeFromQueue, forgetFolder } from './playlist.svelte';
import { advance, openEntry } from './playback.svelte';
import { player } from './player.svelte';
import { t } from './i18n.svelte';
import { PLAYLISTS_KEY, type QueueItem } from './queue-items';
import { opening } from './open.svelte';
import { addToQueue, changedList, initQueueMix, playPlaylist, queueAsItems, queueFileLoaded, queueLoadFailed, queueOpening, queuePathMoved, saveQueueAs, saveQueueChanges } from './queue-mix.svelte';
import { createPlaylist, savedPlaylist, savedPlaylists } from './saved-playlists.svelte';
import { parseTorrentUrl } from './source';
import { trashCurrentFile } from './trash';
import { noteFilmLeaving, noteFilmOpened, noteFilmUp, undoStack } from './undo-log';
import { setProperty } from '$host/mpv';
import type { Attempt } from './latest';
import { removePlaying } from './playlist.svelte';
import { applyResume, prepareResume } from './resume.svelte';
import { beginOpen } from './player.svelte';
import { reopenSource } from './open.svelte';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const KEY = 'http://tracker.example.org/0123456789abcdef0123456789abcdef/announce';
const magnet = (hash: string) => `magnet:?xt=urn:btih:${hash}&dn=Show&tr=${encodeURIComponent(KEY)}`;
const file = (n: number): QueueItem => ({ src: `/films/${n}.mkv` });
const link: QueueItem = { src: 'https://media.example.org/clip.mp4' };

/** The queue in short: a file by its number, a torrent's by its first letter and its index, `*` for one waiting. */
const short = (path: string) => {
  const url = parseTorrentUrl(path);
  if (url) return `${url.infoHash[0]}${url.index}`;
  const ref = /^queued:\/\/torrent\/(\w)\w*\/(\w+)$/.exec(path);
  return ref ? `${ref[1]}${ref[2]}*` : (path.split('/').at(-1) ?? '').replace(/\.\w+$/, '');
};
const queue = () => playlist.all.map((e) => short(e.path)).join(' ');
const now = () => (mpv.at < 0 ? null : short(mpv.list[mpv.at]));
const settle = () => vi.advanceTimersByTimeAsync(400);

initQueueMix();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  localStorage.clear();
  Object.assign(mpv, { list: [], at: -1, opening: false, dead: new Set(), gone: new Set(), given: [], tried: [], refuse: '' });
  undoStack.clear();
  vi.mocked(setProperty).mockClear();
  Object.assign(swarm, { files: { [A]: ['s01e01.mkv', 's01e02.mkv'], [B]: ['film.mkv'] }, asked: [], held: {} });
  trash.calls = [];
  osd.said = [];
  mpv.sync = () => {
    player.playlistPos = mpv.at;
    player.playlistCount = mpv.list.length;
  };
  mpv.up = (path) => {
    player.filePath = path;
    player.filename = 'film';
    player.fileLoads++;
    noteFilmUp();
    opening.busy = false;
    opening.attempting = '';
    applyResume();
    queueFileLoaded();
  };
  mpv.failed = (path) => {
    player.filePath = path;
    queueLoadFailed();
  };
  player.filePath = '';
  player.filename = null;
  opening.busy = false;
});
afterEach(() => {
  player.loopMode = 'off';
  vi.useRealTimers();
});

const start = async (...items: QueueItem[]) => {
  await addToQueue(items);
  await settle();
};

describe('adding', () => {
  it('starts the first with nothing open, and leaves what plays alone after', async () => {
    await start(file(1));
    expect(now()).toBe('1');
    const loads = player.fileLoads;
    await start(link, { src: magnet(A) }, file(2));
    expect(player.fileLoads).toBe(loads);
    expect(queue()).toBe('1 clip aall* 2');
  });

  it('gives mpv only what stands before the first torrent, and never a reference or a magnet', async () => {
    await start(file(1), file(2), { src: magnet(A) }, file(3));
    expect(mpv.list.map(short)).toEqual(['1', '2']);
    for (const path of mpv.given) expect(path).not.toMatch(/^(queued|magnet):/);
    expect(playlist.hasNext).toBe(true);
    // Asked for at its turn, not when it is added.
    expect(swarm.asked).toEqual([]);
  });

  it('keeps a film that is in the list twice', async () => {
    await start(file(1), { src: magnet(B) }, file(1));
    expect(queue()).toBe('1 ball* 1');
  });

  it('adds no subtitle file', async () => {
    await start({ src: '/films/1.srt' });
    expect(mpv.given).toEqual([]);
    expect(osd.said).toEqual([t('queue.nothing_to_add')]);
  });
});

describe('going through it', () => {
  it('shows the wait for a link mpv moved onto by itself, and only while it is not open', async () => {
    await start(file(1), link);
    advance(1);
    await settle();
    queuePathMoved();
    await vi.advanceTimersByTimeAsync(500);
    expect(opening.busy).toBe(false);
    mpv.opening = true;
    queuePathMoved();
    await vi.advanceTimersByTimeAsync(500);
    mpv.opening = false;
    expect(opening.busy).toBe(true);
    opening.busy = false;
  });

  it('opens a torrent at its turn, puts its files in its place, and comes out on the other side', async () => {
    await start(file(1), { src: magnet(A) }, file(2));
    advance(1);
    await settle();
    expect(now()).toBe('a0');
    expect(queue()).toBe('1 a0 a1 2');
    advance(1);
    await settle();
    expect(now()).toBe('a1');
    expect(swarm.asked).toHaveLength(1);
    advance(1);
    await settle();
    expect(now()).toBe('2');
    advance(-1);
    await settle();
    expect(now()).toBe('a1');
    expect(swarm.asked.at(-1)).toBe(magnet(A));
  });

  it('moves a row over a torrent that waits, and what plays goes on', async () => {
    await start(file(1), { src: magnet(B) }, file(2), file(3));
    const loads = player.fileLoads;
    await moveInQueue(3, 1);
    await settle();
    expect(queue()).toBe('1 3 ball* 2');
    expect(mpv.list.map(short)).toEqual(['1', '3']);
    await moveInQueue(0, 3);
    await settle();
    expect(queue()).toBe('3 ball* 2 1');
    expect([now(), player.fileLoads]).toEqual(['1', loads]);
    advance(-1);
    await settle();
    expect(now()).toBe('2');
  });

  it('goes from one torrent to another and back', async () => {
    await start({ src: magnet(A) }, { src: magnet(B) });
    expect(queue()).toBe('a0 a1 ball*');
    openEntry(playlist.all[2]);
    await settle();
    expect([now(), queue()]).toEqual(['b0', 'a0* a1* b0']);
    advance(-1);
    await settle();
    expect([now(), queue()]).toEqual(['a1', 'a0 a1 b0*']);
  });

  it('takes out the one that plays though the next is a torrent', async () => {
    await start(file(1), file(2), { src: magnet(B) });
    advance(1);
    await settle();
    await removeFromQueue(player.playlistPos);
    await settle();
    expect([now(), queue()]).toEqual(['b0', '1 b0']);
  });
});

describe('what does not open', () => {
  it('passes over a torrent nobody answers for, says so, and goes on', async () => {
    delete swarm.files[A];
    await start(file(1), { src: magnet(A) }, file(2));
    advance(1);
    await settle();
    expect(now()).toBe('2');
    expect(osd.said).toContain(t('queue.skipped', { title: 'Show' }));
  });

  it('goes on past a missing file the way it was going', async () => {
    await start(file(1), file(2), file(3));
    openEntry(playlist.all[2]);
    await settle();
    mpv.gone.add('/films/2.mkv');
    advance(-1);
    await settle();
    expect(now()).toBe('1');
  });

  it('goes on to the torrent after a dead link, where mpv has nothing more', async () => {
    mpv.dead.add(link.src);
    await start(file(1), link, { src: magnet(B) }, file(2));
    advance(1);
    await settle();
    expect(now()).toBe('b0');
  });

  it('has its whole queue when the first one fails at once', async () => {
    mpv.dead.add(link.src);
    await start(link, { src: magnet(B) }, file(2));
    expect([now(), queue()]).toEqual(['b0', 'clip b0 2']);
  });

  it('ends, repeating or not, when nothing opens', async () => {
    swarm.files = {};
    mpv.dead.add(link.src);
    player.loopMode = 'all';
    await start({ src: magnet(A) }, link, { src: magnet(B) });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(now()).toBeNull();
    expect(swarm.asked.length).toBeLessThanOrEqual(2);
    expect(mpv.tried.length).toBeLessThanOrEqual(2);
  });

  it('leaves the film alone when a picked one is dead', async () => {
    delete swarm.files[A];
    await start(file(1), { src: magnet(A) }, file(2));
    const loads = player.fileLoads;
    expect(await playEntry(neighbor(1)!)).toBe(false);
    expect([now(), player.fileLoads]).toEqual(['1', loads]);
  });

  describe('picked over a film, and dead only once mpv has it', () => {
    const at = async (pos: number, paused: boolean) => {
      Object.assign(player, { duration: 100, timePos: pos, paused });
      vi.mocked(setProperty).mockClear();
    };
    afterEach(() => void Object.assign(player, { duration: 0, timePos: 0, paused: false }));

    it('brings the film back where it was, from a torrent and from a link', async () => {
      const url = `http://127.0.0.1:${swarm.port}/t/${B}/0/film.mkv`;
      mpv.dead.add(url).add(link.src);
      for (const dead of [{ src: magnet(B) }, link]) {
        await start(file(1), file(2), dead, file(3));
        advance(1);
        await settle();
        await at(42, true);
        undoStack.clear();
        osd.said = [];
        mpv.tried = [];
        openEntry(playlist.all[2]);
        await settle();
        // Of the link mpv held, mpv goes on by itself for an instant; the torrent stands alone in its list.
        expect(mpv.tried.map(short)).toEqual(dead === link ? ['clip', '3', '2'] : ['b0', '2']);
        expect(queue()).toBe(dead === link ? '1 2 clip 3' : '1 2 b0* 3');
        expect(player.playlistPos).toBe(1);
        expect(vi.mocked(setProperty).mock.calls).toEqual(expect.arrayContaining([['start', '42'], ['pause', true]]));
        expect(osd.said.filter((text) => /film|clip/.test(text))).toEqual(osd.said.map(() => t('osd.open_failed_file', { name: dead === link ? 'clip' : 'film' })));
        expect(undoStack.films()).toEqual([]);
        forgetFolder();
        Object.assign(mpv, { list: [], at: -1 });
        Object.assign(player, { filePath: '', filename: null });
      }
    });

    it('brings it back though mpv has gone on to the entry after the dead one', async () => {
      mpv.dead.add('/films/2.mkv');
      await start(file(1), file(2), file(3));
      await at(42, false);
      openEntry(playlist.all[1]);
      await settle();
      expect([now(), queue()]).toEqual(['1', '1 2 3']);
      expect(vi.mocked(setProperty).mock.calls).toContainEqual(['start', '42']);
      // By Next it is passed over as ever.
      advance(1);
      await settle();
      expect(now()).toBe('3');
    });

    it('leaves it to a newer choice', async () => {
      mpv.dead.add(link.src);
      await start(file(1), link, file(2), file(3));
      openEntry(playlist.all[1]);
      while (!mpv.tried.includes(link.src)) await Promise.resolve();
      openEntry(playlist.all[3]);
      await settle();
      expect(now()).toBe('3');
    });
  });

  it('says that nothing more opened when mpv went on by itself to the last, dead one', async () => {
    mpv.dead.add('/films/2.mkv');
    await start(file(1), file(2));
    advance(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(osd.said).toEqual([t('queue.none_left')]);
  });

  it('says nothing of a link that came up after an error on the way', async () => {
    await start(file(1), link);
    osd.said = [];
    player.filePath = link.src;
    queueLoadFailed();
    mpv.up(link.src);
    await settle();
    expect(osd.said).toEqual([]);
  });

  it('lets a newer open win over a torrent still being looked for', async () => {
    await start(file(1), { src: magnet(A) }, file(2));
    openEntry(playlist.all[1]);
    openEntry(playlist.all[2]);
    await settle();
    expect(now()).toBe('2');
  });
});

describe('saved', () => {
  it('keeps what outlives the session, and plays it from where it was left', async () => {
    await start(file(1), { src: magnet(A) }, link);
    advance(1);
    await settle();
    expect(saveQueueAs('  Evening ')).toBe(true);
    const raw = localStorage.getItem(PLAYLISTS_KEY)!;
    expect(raw).not.toMatch(/127\.0\.0\.1|queued:/);
    const [list] = savedPlaylists();
    expect([list.name, list.at]).toEqual(['Evening', 1]);
    expect(list.items.map((i) => [i.src, i.hash, i.file])).toEqual([['/films/1.mkv', undefined, undefined], [magnet(A), A, 0], [magnet(A), A, 1], [link.src, undefined, undefined]]);
    advance(1);
    await settle();
    expect(savedPlaylist(list.id)?.at).toBe(2);
    swarm.port = 6000;
    await playPlaylist(list.id);
    await settle();
    expect(now()).toBe('a1');
    expect(changedList()).toBeNull();
  });

  it('says when the queue is not the list any more, and saves over it', async () => {
    await start(file(1), file(2));
    saveQueueAs('Two');
    await start(file(3));
    const changed = changedList();
    expect(changed?.name).toBe('Two');
    advance(1);
    await settle();
    // Its places are not the list's: nothing is written until it is saved.
    expect(savedPlaylist(changed!.id)?.at).toBe(0);
    saveQueueChanges();
    expect(changedList()).toBeNull();
    expect(savedPlaylist(changed!.id)).toMatchObject({ at: 1, items: [file(1), file(2), file(3)] });
  });

  it('passes over the first of a list when it is gone', async () => {
    const id = createPlaylist('Old', [file(1), file(2)], 0, null)!;
    mpv.gone.add('/films/1.mkv');
    await playPlaylist(id);
    await settle();
    expect(now()).toBe('2');
    expect(queueAsItems().items).toHaveLength(2);
  });
});

describe('while a torrent is being looked for', () => {
  /** Metadata that comes when it is let. */
  const hold = (hash: string) => {
    let come!: () => void;
    swarm.held[hash] = new Promise((r) => (come = r));
    return async () => {
      come();
      await settle();
    };
  };

  it('gives way to another film chosen meanwhile, by a row, by Next or by the queue itself', async () => {
    for (const choose of [() => openEntry(playlist.all[1]), () => advance(1)]) {
      await start(file(1), file(2), { src: magnet(A) });
      const found = hold(A);
      openEntry(playlist.all[2]);
      await settle();
      expect(opening.busy).toBe(true);
      choose();
      await settle();
      expect([now(), opening.busy]).toEqual(['2', false]);
      await found();
      expect([now(), queue()]).toEqual(['2', '1 2 aall*']);
      forgetFolder();
      Object.assign(mpv, { list: [], at: -1 });
      Object.assign(player, { filePath: '', filename: null });
    }
  });

  it('goes into the queue as it is by then', async () => {
    await start(file(1), file(2), { src: magnet(A) }, file(3), file(4));
    const found = hold(A);
    openEntry(playlist.all[2]);
    await settle();
    await addToQueue([file(5)]);
    await removeFromQueue(playlist.all[1].index);
    // The last over the torrent that is being looked for.
    await moveInQueue(4, 1);
    await settle();
    expect(queue()).toBe('1 5 aall* 3 4');
    await found();
    expect([now(), queue()]).toEqual(['a0', '1 5 a0 a1 3 4']);
  });

  it('is not opened once it was taken out, and Next goes on without it', async () => {
    await start(file(1), { src: magnet(A) }, file(2));
    let found = hold(A);
    openEntry(playlist.all[1]);
    await settle();
    await removeFromQueue(playlist.all[1].index);
    await found();
    expect([now(), queue(), opening.busy]).toEqual(['1', '1 2', false]);
    await addToQueue([{ src: magnet(B) }, file(3)]);
    openEntry(playlist.all[1]);
    await settle();
    found = hold(B);
    advance(1);
    await settle();
    await removeFromQueue(playlist.all[2].index);
    await found();
    expect([now(), queue()]).toEqual(['3', '1 2 3']);
  });

  it('takes what is added to a queue that is not on screen yet', async () => {
    const found = hold(A);
    void addToQueue([{ src: magnet(A) }]);
    void addToQueue([file(2)]);
    await settle();
    expect(now()).toBeNull();
    await found();
    expect([now(), queue()]).toEqual(['a0', 'a0 a1 2']);
  });
});

it('keeps two quick presses of Next two steps', async () => {
  await start(file(1), file(2), file(3), file(4));
  advance(1);
  advance(1);
  await settle();
  expect(now()).toBe('3');
});

it('takes two quick presses to a torrent mpv does not hold', async () => {
  await start(file(1), file(2), { src: magnet(A) }, file(3));
  advance(1);
  advance(1);
  await settle();
  expect(now()).toBe('a0');
  advance(1);
  advance(1);
  await settle();
  expect(now()).toBe('3');
});

it('keeps what mpv refused to add, and what came after it, in their order', async () => {
  await start(file(1));
  mpv.refuse = '/films/3.mkv';
  await start(file(2), file(3), file(4));
  expect([queue(), mpv.list.map(short).join(' ')]).toEqual(['1 2 3 4', '1 2']);
  mpv.refuse = '';
  await start(file(5));
  expect(queue()).toBe('1 2 3 4 5');
});

it('leaves alone a film that came up while the queue was being written', async () => {
  await start(file(1), file(2), { src: magnet(A) });
  void addToQueue([file(3)]);
  while (!playlist.all.some((e) => short(e.path) === '3')) await Promise.resolve();
  const gone = removePlaying();
  player.filePath = '/films/2.mkv';
  mpv.at = player.playlistPos = 1;
  await gone;
  await settle();
  expect([now(), swarm.asked, queue()]).toEqual(['2', [], '1 2 aall* 3']);
});

it('has the whole queue though Next is pressed while it is written', async () => {
  const many = Array.from({ length: 40 }, (_, i) => file(i + 1));
  void addToQueue(many);
  while (mpv.list.length < 5) await Promise.resolve();
  advance(1);
  await settle();
  expect(playlist.all).toHaveLength(40);
  expect(now()).toBe('2');
});

it('ends a repeating queue whose torrents are found and do not play', async () => {
  swarm.files = { [A]: ['a.mkv'], [B]: ['b.mkv'] };
  for (const hash of [A, B]) mpv.dead.add(`http://127.0.0.1:${swarm.port}/t/${hash}/0/${hash[0]}.mkv`);
  player.loopMode = 'all';
  await start({ src: magnet(A) }, { src: magnet(B) });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(now()).toBeNull();
  expect(mpv.tried.map(short)).toEqual(['a0', 'b0']);
});

describe('back onto a link', () => {
  it('goes on back past a dead one, not forward again', async () => {
    mpv.dead.add(link.src);
    await start(file(1), file(2), link, file(3));
    openEntry(playlist.all[3]);
    await settle();
    advance(-1);
    await settle();
    expect(now()).toBe('2');
    expect(osd.said).toContain(t('queue.skipped', { title: 'clip' }));
  });

  it('comes back where it was when nothing before opens', async () => {
    mpv.dead.add(link.src);
    await start(file(1));
    await start(file(2));
    mpv.list[0] = link.src;
    playlist.entries = playlist.entries.map((e, i) => (i ? e : { ...e, path: link.src }));
    openEntry(playlist.all[1]);
    await settle();
    advance(-1);
    await settle();
    expect(now()).toBe('2');
  });

  it('gives mpv the rest of the queue once it is up', async () => {
    await start(file(1), link, file(2));
    openEntry(playlist.all[2]);
    await settle();
    advance(-1);
    await settle();
    expect([now(), queue()]).toEqual(['clip', '1 clip 2']);
    expect(mpv.list.map(short)).toEqual(['1', 'clip', '2']);
  });
});

it('remembers where a list with a torrent saved whole was left, and starts there', async () => {
  const id = createPlaylist('Season', [file(1), { src: magnet(A), hash: A }, file(2)], 0, null)!;
  await playPlaylist(id);
  await settle();
  advance(1);
  await settle();
  expect([now(), savedPlaylist(id)?.at, changedList()]).toEqual(['a0', 1, null]);
  advance(1);
  await settle();
  expect(savedPlaylist(id)).toMatchObject({ at: 1, file: 1 });
  advance(1);
  await settle();
  expect([now(), savedPlaylist(id)?.at]).toEqual(['2', 2]);
  advance(-1);
  await settle();
  await playPlaylist(id);
  await settle();
  expect([now(), queue()]).toEqual(['a1', '1 a0 a1 2']);
});

it('names a magnet that has no name by its hash, never by its trackers', async () => {
  await start(file(1), { src: `magnet:?xt=urn:btih:${A}&tr=${encodeURIComponent(KEY)}` }, { src: `magnet:?xt=urn:btih:${'A'.repeat(32)}&tr=${encodeURIComponent(KEY)}` });
  delete swarm.files[A];
  advance(1);
  await settle();
  const shown = JSON.stringify([playlist.all, osd.said, saveQueueAs('x') && savedPlaylists()[0].name]);
  expect(shown).not.toContain('0123456789abcdef0123456789abcdef');
  expect(shown).toContain(`btih:${A}`);
});

it('trashes the film that plays once the torrent after it is up, and goes on with that', async () => {
  await start(file(1), { src: magnet(B) }, file(2));
  const done = trashCurrentFile();
  await settle();
  await done;
  expect(trash.calls.map(({ path, playing }) => [path, playing && short(playing)])).toEqual([['/films/1.mkv', 'b0']]);
  expect(queue()).toBe('b0 2');
});

it('trashes it all the same when nothing after it opens', async () => {
  delete swarm.files[B];
  await start(file(1), { src: magnet(B) });
  void trashCurrentFile();
  await vi.advanceTimersByTimeAsync(5000);
  expect(trash.calls).toEqual([{ path: '/films/1.mkv', playing: null }]);
});

it('brings back the whole mixed queue with undo, though none of its torrents waits', async () => {
  await start(file(1), { src: magnet(A) }, file(2));
  advance(1);
  await settle();
  expect(queue()).toBe('1 a0 a1 2');
  player.filename = 'film';
  noteFilmUp();
  const run = beginOpen();
  noteFilmLeaving(run);
  noteFilmOpened(['/films/9.mkv'], run);
  const film = undoStack.films().at(-2)!;
  expect(film.queue?.map(short)).toEqual(['1', 'a0*', 'a1*', '2']);
  swarm.port = 7000;
  expect(await reopenSource({ path: film.path, queue: film.queue, magnet: magnet(A) }, beginOpen())).toBe('opened');
  await settle();
  expect([now(), queue()]).toEqual(['a0', '1 a0 a1* 2']);
  // Its other file waits like any torrent's, and opens at its turn.
  advance(1);
  await settle();
  expect([now(), queue()]).toEqual(['a1', '1 a0 a1 2']);
});
