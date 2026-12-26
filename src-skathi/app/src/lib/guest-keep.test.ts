/**
 * The first player keeping what an additional window handed over, end to end: the screening of a
 * links list must hold for as long as the player keeps the guest's value, including when its own
 * later write is taken for "the value it had before" and the guest's is put back.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const pending: string[] = [];
vi.mock('$host/new-window', async (orig) => ({
  ...(await orig<typeof import('$host/new-window')>()),
  takeGuestChanges: vi.fn(() => pending.splice(0)),
}));

import { changesBetween, keepGuestChanges, snapshot } from './guest-save';
import { clearHistory, clearRecent, history, identifiedStoreKeys, recentStores, rememberLink, removeAllowedFolder, toggleAllowLinks } from './history.svelte';
import { PLACES_KEY, PLAYLISTS_KEY } from './queue-items';
import { createPlaylist, deletePlaylist, notePlace, renamePlaylist, savedPlaylists, updatePlaylist } from './saved-playlists.svelte';
import { setKnownTorrentRoot } from './privacy';

const LINKS = 'frameplayer.links';
const MAGNET = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567';

beforeEach(() => {
  localStorage.clear();
  setKnownTorrentRoot(null);
});

describe('a links list a guest handed over whole', () => {
  it('stays screened when this window writes back the value it had before', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'], allowLinks: true };
    localStorage.setItem(LINKS, JSON.stringify(['https://example.com/a']));
    pending.push(
      JSON.stringify({
        n: 1,
        stores: [],
        lists: [LINKS],
        recent: { keys: [], cleared: 'frameplayer.recentCleared' },
        changes: [{ k: LINKS, v: JSON.stringify([MAGNET, 'https://example.com/a']) }],
      }),
    );
    await keepGuestChanges();
    expect(JSON.parse(localStorage.getItem(LINKS)!)).toEqual(['https://example.com/a']);
    // This window opens the same link again: it writes the list it had before the guest's change,
    // and the guest's value is put back — as it was screened, never with the magnet.
    rememberLink('https://example.com/a');
    expect(localStorage.getItem(LINKS)).not.toContain('magnet:');
  });

  it('is screened by the rules as they are when it is put back', async () => {
    history.prefs = { enabled: true, excluded: [], allowLinks: true };
    localStorage.setItem(LINKS, JSON.stringify(['https://example.com/a']));
    pending.push(
      JSON.stringify({
        n: 2,
        stores: [],
        lists: [LINKS],
        recent: { keys: [], cleared: 'frameplayer.recentCleared' },
        changes: [{ k: LINKS, v: JSON.stringify(['https://example.com/b', 'https://example.com/a']) }],
      }),
    );
    await keepGuestChanges();
    // A whitelist chosen since, with links off: the held list is private now.
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'], allowLinks: false };
    localStorage.setItem(LINKS, JSON.stringify(['https://example.com/a']));
    expect(localStorage.getItem(LINKS)).not.toContain('example.com/b');
    // Links allowed again: what the screening took out stays out, the held value included.
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'], allowLinks: true };
    localStorage.setItem(LINKS, JSON.stringify(['https://example.com/a']));
    expect(localStorage.getItem(LINKS)).not.toContain('example.com/b');
  });

  it('stays deleted through the switch going off, on again and a folder taken away', async () => {
    history.prefs = { enabled: true, excluded: [], allowed: ['/A', '/B'], allowLinks: true };
    localStorage.setItem(LINKS, JSON.stringify([]));
    pending.push(
      JSON.stringify({
        n: 3,
        stores: [],
        lists: [LINKS],
        recent: { keys: [], cleared: 'frameplayer.recentCleared' },
        changes: [{ k: LINKS, v: JSON.stringify(['https://example.com/c']) }],
      }),
    );
    await keepGuestChanges();
    expect(localStorage.getItem(LINKS)).toContain('example.com/c');
    await toggleAllowLinks(); // off: the purge deletes the link
    expect(localStorage.getItem(LINKS)).not.toContain('example.com/c');
    await toggleAllowLinks(); // on again
    await removeAllowedFolder('/B'); // a narrowing: another purge, another write of the list
    expect(history.prefs.allowLinks).toBe(true);
    expect(history.prefs.allowed).toEqual(['/A']);
    expect(localStorage.getItem(LINKS)).not.toContain('example.com/c');
  });
});

/** Another window: the storage as this player had it, `there` done in it, and what it hands over given back to `here`. */
describe('a saved playlist played in another window', () => {
  const [A, B, C] = ['/films/a.mkv', '/Private/b.mkv', '/films/c.mkv'];
  const items = [A, B, C].map((src) => ({ src }));
  let id = '';

  /** Runs `there` over a copy of the storage, then `here` in this window, then keeps what the other one hands over. */
  async function apart(there: () => void, here: () => void | Promise<void>) {
    const before = snapshot();
    const put = (all: Map<string, string>) => {
      localStorage.clear();
      for (const [k, v] of all) localStorage.setItem(k, v);
    };
    const rules = history.prefs;
    there();
    const after = snapshot();
    put(before);
    history.prefs = rules;
    await here();
    pending.push(JSON.stringify({ n: 1, stores: identifiedStoreKeys(), lists: [LINKS], recent: recentStores(), changes: changesBetween(before, after) }));
    await keepGuestChanges();
  }

  beforeEach(() => {
    history.prefs = { enabled: true, excluded: [] };
    id = createPlaylist('Evening', items, 0, A)!;
  });

  it('hands over where it was left, and nothing of the list', async () => {
    await apart(() => notePlace(id, 2, C), () => {});
    expect(savedPlaylists()[0]).toMatchObject({ name: 'Evening', at: 2 });
  });

  it('undoes no rename, reorder or deletion made here meanwhile', async () => {
    await apart(() => notePlace(id, 2, C), () => {
      renamePlaylist(id, 'Night');
      updatePlaylist(id, [items[2], items[0]], 1, A);
    });
    // The place is found again by its film: it stands first now.
    expect(savedPlaylists()[0]).toMatchObject({ name: 'Night', items: [items[2], items[0]], at: 0 });
    await apart(() => notePlace(id, 1, A), () => void deletePlaylist(id));
    expect(savedPlaylists()).toEqual([]);
  });

  it('saves neither the order nor the place when the storage takes only one', () => {
    notePlace(id, 2, C);
    const before = snapshot();
    const set = localStorage.setItem.bind(localStorage);
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === PLACES_KEY) throw new Error('full');
      set(k, v);
    });
    expect(updatePlaylist(id, [items[2], items[0]], 1, A)).toBe(false);
    full.mockRestore();
    expect(snapshot()).toEqual(before);
    expect(updatePlaylist(id, [items[2], items[0]], 1, A)).toBe(true);
  });

  it('keeps no place this player’s rules refuse, and keeps the list', async () => {
    const left = () => [savedPlaylists()[0].items.length, savedPlaylists()[0].at, localStorage.getItem(PLACES_KEY)?.includes('Private') ?? false];
    await apart(() => notePlace(id, 1, B), () => void (history.prefs = { enabled: true, excluded: ['/Private'] }));
    expect(left()).toEqual([3, 0, false]);
    history.prefs = { enabled: true, excluded: [] };
    await apart(() => notePlace(id, 1, B), () => void (history.prefs = { enabled: false, excluded: [] }));
    expect(left()).toEqual([3, 0, false]);
    history.prefs = { enabled: true, excluded: [] };
    for (const clear of [clearHistory, clearRecent]) {
      await apart(() => notePlace(id, 1, B), async () => {
        await new Promise((r) => setTimeout(r, 5));
        await clear();
      });
      expect(left()).toEqual([3, 0, false]);
    }
  });

  it('is renamed there and back here, and stays as it was named last', async () => {
    await apart(() => void renamePlaylist(id, 'There'), () => {});
    expect(savedPlaylists()[0].name).toBe('There');
    renamePlaylist(id, 'Evening');
    expect(savedPlaylists()[0].name).toBe('Evening');
  });

  it('says when the storage does not take a new name or a deletion', () => {
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    const said = [renamePlaylist(id, 'Night'), deletePlaylist(id), renamePlaylist(id, 'Evening')];
    set.mockRestore();
    expect(said).toEqual([false, false, true]);
    expect(JSON.parse(localStorage.getItem(PLAYLISTS_KEY)!)[id].name).toBe('Evening');
  });
});
