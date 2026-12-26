/**
 * A queue of files, links and torrents, with mpv as a list that goes on by itself when an entry fails, as the real one
 * does (forward only, and idle past its last entry).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mpv = vi.hoisted(() => ({ list: [] as string[], at: -1, opening: false, dead: new Set<string>(), gone: new Set<string>(), given: [] as string[], tried: [] as string[], up: (_: string) => {}, failed: (_: string) => {}, sync: () => {} }));
const swarm = vi.hoisted(() => ({ files: {} as Record<string, string[]>, asked: [] as string[], port: 5000 }));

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
    if (name === 'loadfile') mpv.given.push(a);
    if (name === 'loadfile' && b === 'append') mpv.list.push(a);
    else if (name === 'loadfile' && b === 'insert-at') {
      mpv.list.splice(Number(c), 0, a);
      if (Number(c) <= mpv.at) mpv.at++;
    } else if (name === 'playlist-clear') {
      mpv.list = [mpv.list[mpv.at]];
      mpv.at = 0;
    } else if (name === 'playlist-remove') {
      mpv.list.splice(Number(a), 1);
      if (Number(a) < mpv.at) mpv.at--;
    } else if (name === 'playlist-play-index' || name === 'playlist-next' || name === 'playlist-prev') {
      mpv.at = name === 'playlist-play-index' ? Number(a) : mpv.at + (name === 'playlist-next' ? 1 : -1);
      run();
    }
    mpv.sync();
  }),
  getProperty: vi.fn(async (name: string) => {
    if (name === 'idle-active') return mpv.at < 0;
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
}));
vi.mock('$lib/player.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/player.svelte')>()),
  loadFiles: vi.fn(async ([path]: string[], claim: { stale: boolean }) => {
    if (claim.stale) return false;
    queueOpening();
    forgetFolder();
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
    await Promise.resolve();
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
  Object.assign(mpv, { list: [], at: -1, opening: false, dead: new Set(), gone: new Set(), given: [], tried: [] });
  Object.assign(swarm, { files: { [A]: ['s01e01.mkv', 's01e02.mkv'], [B]: ['film.mkv'] }, asked: [] });
  osd.said = [];
  mpv.sync = () => {
    player.playlistPos = mpv.at;
    player.playlistCount = mpv.list.length;
  };
  mpv.up = (path) => {
    player.filePath = path;
    player.filename = 'film';
    player.fileLoads++;
    queueFileLoaded();
  };
  mpv.failed = (path) => {
    player.filePath = path;
    queueLoadFailed();
  };
  player.filePath = '';
  player.filename = null;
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
