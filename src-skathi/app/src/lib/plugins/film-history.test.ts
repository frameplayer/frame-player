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

import { purgeLinkPosters } from '$host/thumbs';
import { history, isPrivatePath, linkPostersOn, loadRecent, persistPosition, purgePluginHistory, saveResumeSnapshot, toggleLinkPosters } from '$lib/history.svelte';
import { player } from '$lib/player.svelte';
import { sourceId } from '$lib/source';

import { addPluginSource, isPluginRef, parsePluginRef, pluginRef, refOf, setActivePlugins } from './sources';

const purged = purgeLinkPosters as unknown as ReturnType<typeof vi.fn>;

const URL_OF_FILM = 'http://192.168.1.20:8096/Videos/item-1/stream.mkv?static=true&api_key=s3cret';
const REF = 'plugin://org.example.shelf/item-1';

/** Everything in storage, as the text it is. */
const stored = () => Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`).join('\n');

beforeEach(() => {
  localStorage.clear();
  history.prefs.enabled = true;
  history.prefs.excluded = [];
  setActivePlugins(['org.example.shelf', 'org.example.other']);
  addPluginSource({ plugin: 'org.example.shelf', key: 'item-1', url: URL_OF_FILM, title: 'A film', session: 1, options: '' });
});

afterEach(() => {
  history.recent = [];
});

describe('a plugin film’s reference', () => {
  it('names the plugin and its key, and nothing else', () => {
    expect(pluginRef('org.example.shelf', 'item-1')).toBe(REF);
    expect(parsePluginRef(REF)).toEqual({ plugin: 'org.example.shelf', key: 'item-1' });
    expect(parsePluginRef(pluginRef('org.example.shelf', 'a/b c?d'))).toEqual({ plugin: 'org.example.shelf', key: 'a/b c?d' });
    for (const bad of ['plugin://', 'plugin://only', 'plugin://x/', 'http://x/y', '']) expect(parsePluginRef(bad), bad).toBeNull();
    expect(isPluginRef(REF)).toBe(true);
    expect(isPluginRef(URL_OF_FILM)).toBe(false);
  });

  it('is the film’s identity, whatever address it plays from', () => {
    expect(refOf(URL_OF_FILM)).toBe(REF);
    expect(sourceId(URL_OF_FILM)).toBe(REF);
    expect(sourceId(REF)).toBe(REF);
    expect(refOf('http://192.168.1.20:8096/Videos/other/stream.mkv')).toBeNull();
  });
});

describe('what is kept of a plugin’s film', () => {
  it('is a card under its reference: the title, the place, and never the address', async () => {
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    const positions = JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}');
    expect(Object.keys(positions)).toEqual([REF]);
    expect(positions[REF]).toMatchObject({ pos: 600, dur: 6000, title: 'A film', src: REF });
    expect(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}')[REF]).toMatchObject({ src: REF, title: 'A film', done: false });
    for (const leak of ['192.168.1.20', '8096', 's3cret', 'api_key', 'stream.mkv']) expect(stored(), leak).not.toContain(leak);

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
    saveResumeSnapshot();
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

  it('goes with its plugin when the plugin is removed, and another plugin’s stays', async () => {
    addPluginSource({ plugin: 'org.example.other', key: 'x', url: 'https://media.example.com/x.mkv', title: 'Other', session: 2, options: '' });
    persistPosition(URL_OF_FILM, 600, 6000, 'A film');
    persistPosition('https://media.example.com/x.mkv', 600, 6000, 'Other');
    purgePluginHistory('org.example.shelf');
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}'))).toEqual(['plugin://org.example.other/x']);
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.seen') ?? '{}'))).toEqual(['plugin://org.example.other/x']);
    // A plugin whose id begins with another's is another plugin.
    purgePluginHistory('org.example');
    expect(Object.keys(JSON.parse(localStorage.getItem('frameplayer.positions') ?? '{}'))).toEqual(['plugin://org.example.other/x']);
  });
});
