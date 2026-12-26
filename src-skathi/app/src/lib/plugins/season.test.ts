/**
 * A season longer than mpv's playlist is given, watched by its plugin's keys: mpv is a list here, its commands the
 * ones the queue uses. 1180 episodes, of which mpv holds 300.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** mpv's playlist and what it plays. */
const mpv = vi.hoisted(() => ({ list: [] as string[], at: 0, longest: 0, refuses: '', sync: () => {} }));
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: string[] = []) => {
    const [a, b, c] = args;
    if (name === 'loadfile' && a === mpv.refuses) throw new Error('mpv refused it');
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
    } else if (name === 'playlist-move') {
      const now = mpv.list[mpv.at];
      const [moved] = mpv.list.splice(Number(a), 1);
      mpv.list.splice(Number(b) > Number(a) ? Number(b) - 1 : Number(b), 0, moved);
      mpv.at = mpv.list.indexOf(now);
    }
    mpv.longest = Math.max(mpv.longest, mpv.list.length);
    mpv.sync();
  }),
  getProperty: vi.fn(async (name: string) => {
    if (name === 'playlist/count' || name === 'playlist-count') return mpv.list.length;
    const at = /^playlist\/(\d+)\/filename$/.exec(name);
    return at ? (mpv.list[Number(at[1])] ?? null) : null;
  }),
  setProperty: vi.fn(async () => {}),
}));
vi.mock('$lib/player.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/player.svelte')>()),
  loadFiles: vi.fn(async ([path]: string[], claim: { stale: boolean }) => {
    if (claim.stale) return false;
    mpv.list = [path];
    mpv.at = 0;
    mpv.sync();
    return true;
  }),
}));
vi.mock('$host/settings-window', () => ({ canHostWindow: () => false, forcedSettingsPlace: () => null, windowFrame: () => null, playerMinimized: () => false, restorePlayer: () => {} }));

import { onReachedEnd, endOfFile, resetEnd } from '$lib/endscreen.svelte';
import { opening } from '$lib/open.svelte';
import { advance, openEntry } from '$lib/playback.svelte';
import { player } from '$lib/player.svelte';
import { ADVANCE_MS, moveInQueue, neighbor, playlist, removeFromQueue } from '$lib/playlist.svelte';

import { FakeIsolator } from './fake-isolator';
import { MAX_EPISODES } from './film';
import { initPluginPlayback, pluginFileLoaded, pluginLoadFailed } from './playback.svelte';
import { initPlugins, manager, refreshPlugins } from './runtime.svelte';
import { connectPlugins, type PluginHost } from './seam';
import { openPluginRef, pluginSourceOf, refOf } from './sources';

const ID = 'org.example.daily';
const SEASON = Array.from({ length: 1180 }, (_, i) => ({ key: String(i + 1), title: `Episode ${i + 1}` }));
const refTo = (n: number) => `plugin://${ID}/_/${n}`;

/** What the plugin answers for a key; by default the film with its whole season. */
let answer: (key: string) => unknown;
let isolator: FakeIsolator;
const settle = () => vi.advanceTimersByTimeAsync(0);
const keys = () => playlist.all.map((e) => (refOf(e.path) ?? e.path).split('/').at(-1));
const now = () => pluginSourceOf(player.filePath)?.key;

/** The film is loaded, as mpv says it. */
async function loaded() {
  player.filePath = mpv.list[mpv.at];
  player.filename = 'film';
  player.duration = 1400;
  opening.busy = false;
  pluginFileLoaded();
  await settle();
}
async function open(n: number) {
  await openPluginRef(refTo(n));
  await loaded();
}

initPluginPlayback();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  mpv.sync = () => {
    player.playlistPos = mpv.at;
    player.playlistCount = mpv.list.length;
  };
  mpv.longest = 0;
  mpv.refuses = '';
  answer = (key) => ({ url: `https://media.example.org/${key}.mkv`, title: `Episode ${key}`, episodes: SEASON });
  isolator = new FakeIsolator(() => ({ fpStart: () => ({ open: true }), fpOpen: (r) => answer((r as { key: string }).key), fpPlayback: () => undefined }));
  const record = {
    manifest: { id: ID, version: '1.0.0', api: 1, name: 'Daily', permissions: [{ name: 'net' }, { name: 'player.open' }], hosts: ['media.example.org'] },
    locales: {}, hash: 'h', on: true, level: 'vm', origins: [], approved: true,
  };
  connectPlugins({
    isolator,
    host: {
      list: async () => [structuredClone(record)],
      source: async () => ({ code: 'code', locales: {}, hash: 'h' }),
      privateAddresses: async () => [],
      pictures: async () => 'http://127.0.0.1:1/p/',
      refusals: async () => [],
      filmProxy: async () => 'http://127.0.0.1:1',
      filmCookies: async () => null,
      blankLog: async () => {},
    } as unknown as PluginHost,
  });
  initPlugins();
  await refreshPlugins();
  await settle();
});

afterEach(async () => {
  resetEnd();
  pluginLoadFailed();
  await manager.stopAll();
  player.loopMode = 'none' as typeof player.loopMode;
  player.filePath = '';
  vi.useRealTimers();
});

describe('a season of 1180 episodes', () => {
  it('is all in the queue, and mpv has no more than 300 of it around the film', async () => {
    await open(671);
    expect(now()).toBe('671');
    expect(keys()).toEqual(SEASON.map((e) => e.key));
    expect(mpv.list).toHaveLength(300);
    expect(mpv.longest).toBe(300);
    expect([mpv.list[0], mpv.list.at(-1)]).toEqual([refTo(521), refTo(820)]);
    expect(playlist.all.filter((e) => e.index === player.playlistPos).map((e) => e.path)).toEqual([player.filePath]);
    expect(new Set(playlist.all.map((e) => e.index)).size).toBe(1180);
    // Addresses are not in it: the film's own alone.
    expect(playlist.all.filter((e) => !e.path.startsWith('plugin://'))).toHaveLength(1);
  });

  it('opens the first and the last from the panel, and goes on from there', async () => {
    await open(671);
    openEntry(playlist.all[0]);
    await settle();
    await loaded();
    expect(now()).toBe('1');
    expect(playlist.hasPrevious).toBe(false);
    expect(neighbor(-1)).toBeNull();
    expect(neighbor(1)?.title).toBe('Episode 2');
    openEntry(playlist.all[1179]);
    await settle();
    await loaded();
    expect(now()).toBe('1180');
    expect(playlist.hasNext).toBe(false);
    expect(neighbor(1)).toBeNull();
    expect(keys()).toHaveLength(1180);
    player.loopMode = 'all';
    expect(neighbor(1)?.title).toBe('Episode 1');
  });

  it('goes over an edge of what mpv holds with Next, Previous and by itself', async () => {
    // The plugin names no season in its answers: the queue as it stands is the season.
    await open(671);
    answer = (key) => ({ url: `https://media.example.org/${key}.mkv`, title: `Episode ${key}` });
    // The viewer took out what stood between the film and the edges.
    for (let n = 0; n < 149; n++) await removeFromQueue(mpv.at + 1);
    for (let n = 0; n < 150; n++) await removeFromQueue(0);
    await settle();
    expect(mpv.list).toHaveLength(1);
    expect([playlist.hasPrevious, playlist.hasNext, playlist.hasQueue]).toEqual([true, true, true]);
    expect([neighbor(-1)?.title, neighbor(1)?.title]).toEqual(['Episode 520', 'Episode 821']);
    advance(1);
    await settle();
    await loaded();
    expect(now()).toBe('821');
    expect(keys()).toHaveLength(1180 - 299);
    advance(-1);
    await settle();
    await loaded();
    advance(-1);
    await settle();
    await loaded();
    expect(now()).toBe('520');
    playlist.autoAdvance = true;
    onReachedEnd();
    expect(endOfFile.advancing).toBe(true);
    await vi.advanceTimersByTimeAsync(ADVANCE_MS);
    await loaded();
    expect(now()).toBe('671');
  });

  it('keeps what the viewer removes and moves, inside what mpv holds, outside and across', async () => {
    await open(671);
    const at = (key: string) => keys().indexOf(key);
    await removeFromQueue(playlist.all[at('5')].index);
    await removeFromQueue(playlist.all[at('1100')].index);
    await removeFromQueue(playlist.all[at('672')].index);
    await settle();
    expect(keys()).toHaveLength(1177);
    expect(neighbor(1)?.title).toBe('Episode 673');
    await moveInQueue(at('1180'), at('671') + 1);
    expect(neighbor(1)?.title).toBe('Episode 1180');
    expect(mpv.list.length).toBeLessThanOrEqual(300);
    expect(mpv.list[mpv.at]).toBe(player.filePath);
    await moveInQueue(at('673'), at('671'));
    expect(neighbor(-1)?.title).toBe('Episode 673');
    expect(keys()).toHaveLength(1177);
    expect(new Set(keys()).size).toBe(1177);
    answer = (key) => ({ url: `https://media.example.org/${key}.mkv`, title: `Episode ${key}` });
    advance(1);
    await settle();
    await loaded();
    expect(now()).toBe('1180');
    expect(keys()).toHaveLength(1177);
    expect(neighbor(1)?.title).toBe('Episode 674');
  });

  it('loses nothing when an entry is removed while the order is written, nor when mpv refuses one', async () => {
    await open(671);
    const at = (key: string) => keys().indexOf(key);
    const gone = [playlist.all[at('5')].index, playlist.all[at('672')].index];
    mpv.refuses = refTo(700);
    const moved = moveInQueue(at('1180'), at('671') + 1);
    await Promise.all([moved, ...gone.map((index) => removeFromQueue(index))]);
    await settle();
    expect(mpv.list).not.toContain(refTo(700));
    expect(keys().slice().sort()).toEqual(SEASON.map((e) => e.key).filter((k) => k !== '5' && k !== '672').sort());
    expect(neighbor(1)?.title).toBe('Episode 1180');
  });

  it('goes on to the next when the one playing is removed, and keeps it when there is no next to be had', async () => {
    await open(671);
    answer = () => ({ refused: 'network' });
    await removeFromQueue(player.playlistPos);
    expect(now()).toBe('671');
    expect(keys()).toHaveLength(1180);
    answer = (key) => ({ url: `https://media.example.org/${key}.mkv`, title: `Episode ${key}` });
    await removeFromQueue(player.playlistPos);
    await loaded();
    expect(now()).toBe('672');
    expect(keys()).toHaveLength(1179);
    expect(keys()).not.toContain('671');
    expect(neighbor(-1)?.title).toBe('Episode 670');
  });

  it('stays where it is when its plugin refuses the next, which is not skipped', async () => {
    await open(671);
    const asked: string[] = [];
    answer = (key) => (asked.push(key), { refused: 'unavailable', action: 'retry' });
    playlist.autoAdvance = true;
    onReachedEnd();
    await vi.advanceTimersByTimeAsync(ADVANCE_MS * 4);
    expect(asked).toEqual(['672']);
    expect(now()).toBe('671');
    expect(keys()).toHaveLength(1180);
  });

  it('may be as long as the kit is told it may', async () => {
    await open(671);
    expect(isolator.alive[0].calls.find(([name]) => name === 'fpStart')?.[1][0]).toMatchObject({ episodes: MAX_EPISODES });
  });
});
