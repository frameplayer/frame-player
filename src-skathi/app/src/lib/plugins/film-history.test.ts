/**
 * What is kept of a film a plugin opened: its card, under its reference, and nothing of its
 * address.
 *
 * The address is a server of the viewer's own, often with a key in it. These tests write through
 * the history's own writer and then read every store back as text, since a leak here is a string
 * in storage nobody looks at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/thumbs', async (orig) => ({
  ...(await orig<typeof import('$host/thumbs')>()),
  forgetThumbsUnder: vi.fn(async () => 0),
  posterSaved: vi.fn(async () => {
    throw new Error('no saved poster');
  }),
  purgeLinkPosters: vi.fn(async () => {}),
  clearThumbCache: vi.fn(async () => {}),
  forgetPoster: vi.fn(async () => {}),
  prunePosters: vi.fn(async () => {}),
  posterFrame: vi.fn(async () => {
    throw new Error('no frame');
  }),
  posterFrameWide: vi.fn(async () => {
    throw new Error('no frame');
  }),
}));
vi.mock('$host/files', async (orig) => ({
  ...(await orig<typeof import('$host/files')>()),
  pathsExist: vi.fn(async (args: { paths: string[] }) => args.paths.map(() => false)),
  setPrivatePaths: vi.fn(async () => {}),
}));

import { forgetPoster, purgeLinkPosters } from '$host/thumbs';
import { forgetRecents, history, isPrivatePath, linkPostersOn, loadRecent, ownRecordOf, persistPosition, delaysFor, purgePluginHistory, rememberDelay, rememberTrack, saveResumeSnapshot, toggleLinkPosters, trackWishFor, undoForget } from '$lib/history.svelte';
import { player } from '$lib/player.svelte';
import { parseTorrentUrl, sourceId } from '$lib/source';

import { contentOf } from '$lib/sync/content';

import { BEGINNING } from './resume-decision';
import { addPluginSource, addressOfOpening, isPluginOpening, isPluginRef, parsePluginRef, pluginGroupKey, pluginRef, refOf, setActivePlugins, type PluginSource } from './sources';

const dropped = forgetPoster as unknown as ReturnType<typeof vi.fn>;
const purged = purgeLinkPosters as unknown as ReturnType<typeof vi.fn>;

const URL_OF_FILM = 'http://192.168.1.20:8420/films/item-1/stream.mkv?static=true&token=s3cret';
const REF = 'plugin://org.example.shelf/home/item-1';

const film = (over: Partial<PluginSource> = {}): PluginSource => ({
  plugin: 'org.example.shelf', source: 'home', key: 'item-1', group: '', url: URL_OF_FILM, title: 'A film', session: 1, options: '',
  start: BEGINNING, audio: null, subtitle: null, ...over,
});

/** Everything in storage, as the text it is. */
const stored = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) as string).map((k) => `${k}=${localStorage.getItem(k)}`).join('\n');

beforeEach(() => {
  localStorage.clear();
  history.prefs.enabled = true;
  history.prefs.excluded = [];
  setActivePlugins(['org.example.shelf', 'org.example.other']);
  addPluginSource(film());
});

afterEach(() => {
  history.recent = [];
  vi.useRealTimers();
});

describe('a plugin film’s reference', () => {
  const id = (key: string, source = '') => ({ plugin: 'org.example.shelf', source, key });

  it('names the plugin, the source and the key, and nothing else', () => {
    expect(pluginRef(id('item-1', 'home'))).toBe(REF);
    expect(pluginRef(id('item-1'))).toBe('plugin://org.example.shelf/_/item-1');
    expect(isPluginRef(REF)).toBe(true);
    expect(isPluginRef(URL_OF_FILM)).toBe(false);
  });

  it.each([id('item-1', 'home'), id('item-1'), id('a/b c?d#e%2F', 'x/y'), id('_', '_'), id('группа', 'https://h.example.org/'), id('..', '.')])('reads back as what it was made of: %o', (film) => {
    expect(parsePluginRef(pluginRef(film))).toEqual(film);
  });

  it('is nothing else that begins like one', () => {
    for (const bad of ['plugin://', 'plugin://only', 'plugin://x/', 'plugin://x/y', 'plugin://x//k', 'plugin://x/_/', 'plugin://x/_/%', 'plugin://x/_/group/s1', 'http://x/y', '']) expect(parsePluginRef(bad), bad).toBeNull();
  });

  it('is never a group’s scope, which begins the same', () => {
    const group = pluginGroupKey(id('k', 'home'), 'season-1') as string;
    expect(group).toBe('plugin://org.example.shelf/home/group/season-1');
    expect(parsePluginRef(group)).toBeNull();
    expect(pluginGroupKey(id('k'), '')).toBeNull();
  });

  it('is the film’s identity, whatever address it plays from', () => {
    expect(refOf(URL_OF_FILM)).toBe(REF);
    expect(sourceId(URL_OF_FILM)).toBe(REF);
    expect(sourceId(REF)).toBe(REF);
    expect(refOf('http://192.168.1.20:8420/films/other/stream.mkv')).toBeNull();
  });
});

describe('what is kept of a plugin’s film', () => {
  it('is a card under its reference: the title, the place, and never the address', async () => {
    // A fixed clock: the time is stored too, and a current one can hold the port's digits.
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    const positions = JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}');
    expect(Object.keys(positions)).toEqual([REF]);
    expect(positions[REF]).toMatchObject({ pos: 600, dur: 6000, title: 'A film', src: REF });
    expect(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}')[REF]).toMatchObject({ src: REF, title: 'A film', done: false });
    for (const leak of ['192.168.1.20', '8420', 's3cret', 'token', 'stream.mkv']) expect(stored(), leak).not.toContain(leak);

    await loadRecent();
    expect(history.recent.map((r) => [r.id, r.path, r.title, r.pos])).toEqual([[REF, REF, 'A film', 600]]);
  });

  it('leaves "continue watching" when it is finished, and stays in "recently watched"', () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    persistPosition(URL_OF_FILM, 5990, 6000, 'A film');
    expect(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}')).toEqual({});
    expect(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}')[REF]).toMatchObject({ done: true, src: REF });
  });

  it('is nothing while the history is off', () => {
    history.prefs.enabled = false;
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    expect(localStorage.getItem('frameplayer.positions')).toBeNull();
    expect(localStorage.getItem('frameplayer.seen')).toBeNull();
  });

  it('is not its address in any other way: the address stays private, and no snapshot is taken of it', () => {
    expect(isPrivatePath(URL_OF_FILM)).toBe(true);
    // The reference is not private: it is what the card is filed under.
    expect(isPrivatePath(REF)).toBe(false);
    player.filePath = URL_OF_FILM;
    saveResumeSnapshot({ pos: 600, paused: false });
    expect(stored()).not.toContain('192.168.1.20');
    player.filePath = null;
  });

  it('is not shown while its plugin is off, and is back when the plugin is on again', async () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    setActivePlugins([]);
    await loadRecent();
    expect(history.recent).toEqual([]);
    // Hidden, not forgotten.
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}'))).toEqual([REF]);
    setActivePlugins(['org.example.shelf']);
    await loadRecent();
    expect(history.recent.map((r) => r.id)).toEqual([REF]);
  });

  it('keeps a frame only behind the switch for links’ posters, which takes it away again', async () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    await loadRecent();
    history.recent[0].poster = 'blob:a-frame';
    expect(linkPostersOn()).toBe(true);
    await toggleLinkPosters();
    expect(purged).toHaveBeenCalled();
    expect(history.recent.find((r) => r.id === REF)?.poster ?? null).toBeNull();
    await toggleLinkPosters();
  });

  it('keeps that it was finished apart from the lists, until it is watched again', () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    expect(ownRecordOf(REF)).toMatchObject({ pos: 600, dur: 6000 });
    persistPosition(URL_OF_FILM, 5990, 6000, 'A film');
    localStorage.removeItem('frameplayer.seen');
    expect(ownRecordOf(REF)).toMatchObject({ done: true, dur: 6000 });
    // Opened again and left at once: still finished. Watched for a while: not any more.
    persistPosition(URL_OF_FILM, 3, 6000, 'A film');
    expect(ownRecordOf(REF)?.done).toBe(true);
    persistPosition(URL_OF_FILM, 700, 6000, 'A film');
    expect(ownRecordOf(REF)).toMatchObject({ pos: 700 });
    expect(ownRecordOf(REF)?.done).toBeUndefined();
    expect(stored()).not.toContain('192.168.1.20');
  });

  it('keeps no such record of a file that is not a plugin’s', () => {
    persistPosition('/films/a.mkv', 5990, 6000, 'A');
    expect(localStorage.getItem('frameplayer.finished')).toBeNull();
  });

  it('is a link to the folder rules: kept outside a whitelist only where links are', () => {
    history.prefs.allowed = ['/films'];
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    rememberTrack(URL_OF_FILM, 'audio', 'no');
    expect(stored()).not.toContain('plugin://');
    history.prefs.allowLinks = true;
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    expect(isPrivatePath(REF)).toBe(false);
    expect(stored()).toContain(REF);
    history.prefs.allowed = [];
    history.prefs.allowLinks = false;
  });

  it('is private by its address alone, where a reload lost whose film it is', async () => {
    const url = addressOfOpening('https://media.example.com/3.mkv?key=s3cret');
    expect(refOf(url)).toBeNull();
    // Known for a plugin's without its options: mpv is not handed it without the gate.
    expect(isPluginOpening(url)).toBe(true);
    expect(isPluginOpening('https://media.example.com/3.mkv#fp-film')).toBe(false);
    expect(isPluginOpening('https://media.example.com/3.mkv')).toBe(false);
    expect(isPrivatePath(url)).toBe(true);
    persistPosition(url, 600, 6000, 'A film');
    expect(stored()).not.toContain('3.mkv');
    expect(await contentOf(url, { title: 'A film', duration: 6000, torrent: null })).toEqual({ kind: 'hidden' });
  });

  it('is not told to a room, which gets a file with no name', async () => {
    expect(await contentOf(URL_OF_FILM, { title: 'A film', duration: 6000, torrent: null })).toEqual({ kind: 'hidden' });
    expect(await contentOf('https://media.example.com/another.mkv', { title: 'B', duration: 1, torrent: null })).toMatchObject({ kind: 'url' });
  });

  it('is a film whatever its key ends in', () => {
    const url = 'https://media.example.com/7.mkv';
    addPluginSource(film({ key: 'preview.mp3', url }));
    persistPosition(url, 590, 600, 'A short film');
    expect(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}')['plugin://org.example.shelf/home/preview.mp3']).toMatchObject({ done: true });
  });

  it('has its tracks under its own group when its address looks like a torrent’s', () => {
    const hash = 'a'.repeat(40);
    const of = (key: string) => film({ key, url: `http://127.0.0.1:8000/t/${hash}/${key}`, group: 'season-1' });
    addPluginSource(of('0'));
    addPluginSource(of('1'));
    const wish = { lang: 'de', title: 'Main', codec: 'aac', forced: false, index: 1 };
    rememberTrack(of('0').url, 'audio', wish);
    expect(trackWishFor(of('1').url, 'audio')).toEqual(wish);
    expect(stored()).not.toContain(hash);
  });

  it('is not told to a room either when its address looks like a torrent’s', async () => {
    const url = `http://127.0.0.1:8000/t/${'a'.repeat(40)}/0`;
    addPluginSource(film({ url }));
    expect(parseTorrentUrl(url)).not.toBeNull();
    expect(await contentOf(url, { title: 'A film', duration: 6000, torrent: null })).toEqual({ kind: 'hidden' });
  });

  it('has its tracks remembered for itself and for its group, of that source alone', () => {
    const next = film({ key: 'item-2', url: 'http://192.168.1.20:8420/2.mkv', group: 'season-1' });
    const elsewhere = film({ key: 'item-2', source: 'away', url: 'http://192.168.1.21:8420/2.mkv', group: 'season-1' });
    addPluginSource(film({ group: 'season-1' }));
    addPluginSource(next);
    addPluginSource(elsewhere);
    const wish = { lang: 'de', title: 'Main', codec: 'aac', forced: false, index: 1 };
    rememberTrack(URL_OF_FILM, 'audio', wish);
    rememberDelay(URL_OF_FILM, 'sub', 0.5);
    expect(trackWishFor(URL_OF_FILM, 'audio')).toEqual(wish);
    expect(trackWishFor(next.url, 'audio')).toEqual(wish);
    expect(trackWishFor(elsewhere.url, 'audio')).toBeNull();
    expect(delaysFor(next.url).sub).toBe(0);
    expect(delaysFor(URL_OF_FILM).sub).toBe(0.5);
    expect(stored()).not.toContain('192.168.1.2');
    purgePluginHistory('org.example.shelf');
    expect(stored()).not.toContain('plugin://');
  });

  it('is not written back while it plays on after its plugin was removed, and leaves no mark', () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    purgePluginHistory('org.example.shelf');
    persistPosition(URL_OF_FILM, 700, 6000, 'A film');
    rememberTrack(URL_OF_FILM, 'audio', 'no');
    expect(stored()).not.toContain('plugin://');
    expect(localStorage.getItem('frameplayer.forgotten')).toBeNull();
    // Installed again: kept again.
    setActivePlugins(['org.example.shelf']);
    persistPosition(URL_OF_FILM, 700, 6000, 'A film');
    expect(ownRecordOf(REF)).toMatchObject({ pos: 700 });
  });

  it('goes with its poster when the plugin is removed, the one playing too, and is not put back by an undo', async () => {
    const forgotten = () => dropped.mock.calls.map(([args]) => (args as { id: string }).id);
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    await loadRecent();
    player.filePath = URL_OF_FILM;
    dropped.mockClear();
    purgePluginHistory('org.example.shelf');
    expect(forgotten()).toEqual([REF]);
    player.filePath = null;

    setActivePlugins(['org.example.shelf']);
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    await loadRecent();
    forgetRecents(history.recent, 'A film');
    dropped.mockClear();
    purgePluginHistory('org.example.shelf');
    expect(forgotten()).toEqual([REF]);
    undoForget();
    expect(ownRecordOf(REF)).toBeNull();
    expect(history.removedName).toBeNull();
  });

  it('goes with its plugin when the plugin is removed, and another plugin’s stays', async () => {
    addPluginSource(film({ plugin: 'org.example.other', source: '', key: 'x', url: 'https://media.example.com/x.mkv', title: 'Other', session: 2 }));
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    persistPosition('https://media.example.com/x.mkv', 600, 6000, 'Other');
    purgePluginHistory('org.example.shelf');
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}'))).toEqual(['plugin://org.example.other/_/x']);
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}'))).toEqual(['plugin://org.example.other/_/x']);
    // A store that cannot be read cannot be shown to be without it; one that does not name the plugin is let be.
    const kept = localStorage.getItem('frameplayer.positions') as string;
    localStorage.setItem('frameplayer.positions', '{"plugin://org.example.shelf/_/1":');
    localStorage.setItem('frameplayer.pins', '{"/films/mine.mkv":');
    expect(purgePluginHistory('org.example.shelf')).toBe(true);
    expect(localStorage.getItem('frameplayer.positions')).toBeNull();
    expect(localStorage.getItem('frameplayer.pins')).not.toBeNull();
    localStorage.removeItem('frameplayer.pins');
    localStorage.setItem('frameplayer.positions', kept);
    // A title that has the words of a reference in it is nothing of the plugin's.
    persistPosition('/films/mine.mkv', 600, 6000, 'plugin://org.example.shelf/home/a');
    expect(purgePluginHistory('org.example.shelf')).toBe(true);
    localStorage.setItem('frameplayer.positions', JSON.stringify({ 'plugin://org.example.other/_/x': { pos: 600, dur: 6000, ts: 1 } }));
    // A plugin whose id begins with another's is another plugin.
    purgePluginHistory('org.example');
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}'))).toEqual(['plugin://org.example.other/_/x']);
  });
});
