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

import { keepGuestChanges } from './guest-save';
import { history, rememberLink, removeAllowedFolder, toggleAllowLinks } from './history.svelte';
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
