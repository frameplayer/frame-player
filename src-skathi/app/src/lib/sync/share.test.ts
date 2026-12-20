import { beforeEach, describe, expect, it, vi } from 'vitest';

// Who is told what, and when: above all that nothing starts before a yes and that an offer reaches
// nobody who did not give one. The host and the relay are pretended; `$effect` does not run in a test.
type Member = { id: string; name: string; ready: boolean; caps?: string[] };
const sent: { to: string; word: Record<string, unknown> }[] = [];
const calls: [string, unknown][] = [];
vi.mock('./wire.svelte', async (orig) => ({
  ...(await orig<typeof import('./wire.svelte')>()),
  sendSignal: (to: string, data: string) => {
    sent.push({ to, word: JSON.parse(data) });
    return true;
  },
}));
const MINE = { id: [9], addrs: ['203.0.113.9:1'] };
const mark = Array.from({ length: 16 }, () => 7);
vi.mock('$host/share', () => ({
  canShare: () => true,
  shareSend: vi.fn(async (a: unknown) => (calls.push(['send', a]), { key: 'k', mark, size: 1000 })),
  shareTake: vi.fn(async (a: unknown) => (calls.push(['take', a]), { offer: MINE })),
  shareMember: vi.fn(async (a: unknown) => void calls.push(['member', a])),
  shareForget: vi.fn(async (a: unknown) => void calls.push(['forget', a])),
  shareStatus: vi.fn(async () => ({ offer: MINE, udp: 'stable', ready: true, hashed: 0, url: null, have: 0, down: 0, up: 0, members: {}, fault: null })),
  shareStop: vi.fn(async () => void calls.push(['stop', null])),
}));

import { shareMember, shareStatus, type ShareStatus } from '$host/share';

import { history } from '../history.svelte';
import { player } from '../player.svelte';
import { torrentPrefs } from '../torrent/prefs.svelte';
import { emptyTimeline } from './protocol';
import { confirmSend, confirmTake, endShare, lineOf, maySend, onShareWord, refuseTake, share, shareRoomChanged } from './share.svelte';
import type { SharedFile } from './share-source';
import { wire } from './wire.svelte';

const film: SharedFile = { kind: 'file', title: 'Film.mkv', duration: 5400, size: 1000, hash: 'ab12' };
const member = (id: string, caps: string[] | undefined = ['file', 'share']): Member => ({ id, name: id, ready: true, caps });
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const offers = (id = 's1', over = {}) => JSON.stringify({ t: 'share', id, key: 'k', mark, size: 1000, film, ...over });
const said = (t: string) => sent.filter((s) => s.word.t === t);

beforeEach(() => {
  endShare();
  wire.phase = 'off';
  shareRoomChanged(false);
  wire.phase = 'joined';
  wire.me = 'me';
  wire.caps = ['signal'];
  wire.members = [member('me'), member('anna'), member('boris')];
  wire.timeline = { ...emptyTimeline(), content: film };
  wire.elsewhere = false;
  player.filename = null;
  player.filePath = null;
  torrentPrefs.proxy = '';
  share.failure = '';
  sent.length = calls.length = 0;
});

describe('the sender', () => {
  beforeEach(() => {
    player.filename = 'Film.mkv';
    player.filePath = '/films/Film.mkv';
  });

  it('may send only the very film the room watches, from a file of their own, where the relay carries it', () => {
    expect(maySend(true)).toBe(true);
    expect(maySend(false)).toBe(false);
    wire.caps = [];
    expect(maySend(true)).toBe(false);
    wire.caps = ['signal'];
    player.filePath = 'https://example.org/film.mkv';
    expect(maySend(true)).toBe(false);
  });

  it('does not send another file opened under the question, nor one whose folder was excluded since', async () => {
    await confirmSend(false);
    const before = history.prefs;
    history.prefs = { ...before, excluded: ['/films'] };
    expect(maySend(true)).toBe(false);
    await confirmSend(true);
    history.prefs = before;
    expect([calls, sent]).toEqual([[], []]);
  });

  it('gives no address to a guest who takes the yes back while the host is asked', async () => {
    await confirmSend(true);
    let answer!: (s: ShareStatus) => void;
    vi.mocked(shareStatus).mockImplementationOnce(() => new Promise((done) => (answer = done)));
    onShareWord('anna', JSON.stringify({ t: 'join', id: share.id, offer: { id: [1] } }));
    await settle();
    onShareWord('anna', JSON.stringify({ t: 'leave', id: share.id }));
    answer({ offer: MINE } as unknown as ShareStatus);
    await settle();
    expect(said('peer')).toEqual([]);
  });

  it('gives no address to a guest who takes the yes back while the host adds them', async () => {
    await confirmSend(true);
    let added!: () => void;
    vi.mocked(shareMember).mockImplementationOnce(() => new Promise((done) => (added = done)));
    onShareWord('anna', JSON.stringify({ t: 'join', id: share.id, offer: { id: [1] } }));
    onShareWord('anna', JSON.stringify({ t: 'leave', id: share.id }));
    calls.length = 0;
    added();
    await settle();
    expect(said('peer')).toEqual([]);
    expect(calls).toEqual([['forget', { who: 'anna' }]]);
  });

  it('stopped while it starts is stopped in the host too', async () => {
    const started = confirmSend(true);
    endShare();
    await started;
    expect(calls.map(([c]) => c)).toEqual(['send', 'stop']);
    expect([share.role, share.starting]).toEqual([null, false]);
  });

  it('offers the film to everybody without an address, and gives its own only to who said yes', async () => {
    wire.members = [...wire.members, member('old', ['file'])];
    await confirmSend(true);
    expect(said('share').map((s) => s.to)).toEqual(['anna', 'boris']);
    expect(JSON.stringify(sent)).not.toContain('203.0.113.9');
    expect(share.members.old.answer).toBe('old');

    const id = said('share')[0].word.id;
    onShareWord('anna', JSON.stringify({ t: 'join', id, offer: { id: [1] } }));
    await settle();
    expect(said('peer')).toMatchObject([{ to: 'anna', word: { who: 'me', offer: MINE } }]);
    onShareWord('boris', JSON.stringify({ t: 'no', id }));
    expect(share.members.boris.answer).toBe('no');
    expect(sent.some((s) => s.to === 'boris' && s.word.t === 'peer')).toBe(false);

    // Another yes: the two guests are told of each other.
    sent.length = 0;
    onShareWord('boris', JSON.stringify({ t: 'join', id, offer: { id: [2] } }));
    await settle();
    expect(said('peer').map((s) => [s.to, s.word.who])).toEqual([['boris', 'me'], ['boris', 'anna'], ['anna', 'boris']]);
  });

  it('offers it to who joins later, and cuts off who left', async () => {
    await confirmSend(true);
    const id = said('share')[0].word.id;
    onShareWord('anna', JSON.stringify({ t: 'join', id, offer: { id: [1] } }));
    await settle();
    sent.length = 0;
    wire.members = [member('me'), member('boris'), member('vera')];
    shareRoomChanged(false);
    expect(said('share').map((s) => s.to)).toEqual(['vera']);
    expect(calls).toContainEqual(['forget', { who: 'anna' }]);
  });

  it('reads nothing and says nothing with a proxy set', async () => {
    torrentPrefs.proxy = 'socks5://localhost:1080';
    await confirmSend(true);
    expect([calls, sent]).toEqual([[], []]);
  });
});

describe('a guest', () => {
  it('is asked, and nothing starts before the yes', async () => {
    onShareWord('anna', offers());
    expect(share.dialog).toBe('take');
    expect([calls, sent]).toEqual([[], []]);
    expect(await confirmTake()).toBe(true);
    expect(calls[0]).toMatchObject(['take', { key: 'k', size: 1000 }]);
    expect(sent).toEqual([{ to: 'anna', word: { t: 'join', id: 's1', offer: MINE } }]);
  });

  it('says no by closing the question, which does not come back by itself', () => {
    onShareWord('anna', offers());
    refuseTake();
    expect(sent).toEqual([{ to: 'anna', word: { t: 'no', id: 's1' } }]);
    onShareWord('anna', offers());
    expect(share.dialog).toBeNull();
    expect(share.onOffer).toBe(true);
  });

  it('is not offered a film the room does not watch', () => {
    onShareWord('anna', offers('s1', { film: { ...film, hash: 'cd34' } }));
    expect(share.dialog).toBeNull();
    expect(share.onOffer).toBe(false);
  });

  it('whose film stopped coming may take it again from a new sharing', async () => {
    onShareWord('anna', offers());
    await confirmTake();
    expect(lineOf('me')?.key).toBe('share.row_connecting');
    onShareWord('anna', JSON.stringify({ t: 'stop', id: 's1' }));
    expect([share.role, share.senderGone, share.again]).toEqual(['guest', true, false]);
    // What is here goes on playing, and no row promises more of it.
    expect(lineOf('me')).toBeNull();
    onShareWord('anna', offers('s2'));
    expect([share.senderGone, share.again, share.dialog]).toEqual([true, true, 'take']);
    expect(said('join')).toHaveLength(1);
    expect(await confirmTake()).toBe(true);
    expect(share.senderGone).toBe(false);
    expect(said('join').map((s) => s.word.id)).toEqual(['s1', 's2']);
  });

  it('is asked again when another member offers the share they are in', async () => {
    onShareWord('anna', offers());
    await confirmTake();
    share.status = await shareStatus();
    wire.members = wire.members.filter((m) => m.id !== 'anna');
    shareRoomChanged(false);
    onShareWord('boris', offers());
    expect([said('join').length, share.senderGone, share.dialog]).toEqual([1, true, 'take']);
    expect(await confirmTake()).toBe(false);
    expect(said('join').map((s) => s.to)).toEqual(['anna', 'boris']);
    expect([share.senderGone, calls.filter(([c]) => c === 'take').length]).toEqual([false, 1]);
  });

  it('hears of the others from the sender alone', async () => {
    onShareWord('anna', offers());
    await confirmTake();
    calls.length = 0;
    onShareWord('boris', JSON.stringify({ t: 'peer', id: 's1', who: 'x', offer: { id: [3] } }));
    expect(calls).toEqual([]);
    onShareWord('anna', JSON.stringify({ t: 'peer', id: 's1', who: 'boris', offer: { id: [3] } }));
    expect(calls).toEqual([['member', { who: 'boris', offer: { id: [3] } }]]);
  });

  it('keeps the first sender while they are in the room, and asks about them when they come back under another id', async () => {
    onShareWord('anna', offers());
    await confirmTake();
    onShareWord('boris', offers('s2'));
    onShareWord('boris', offers('s1'));
    expect(share.offered).toMatchObject({ id: 's1', from: 'anna' });
    wire.members = [member('me'), member('boris')];
    shareRoomChanged(false);
    expect(share.senderGone).toBe(true);
    wire.members = [member('me'), member('boris'), member('anna2')];
    onShareWord('anna2', offers('s1', { key: 'other' }));
    expect(share.senderGone).toBe(true);
    share.status = await shareStatus();
    onShareWord('anna2', offers('s1'));
    expect([share.senderGone, share.dialog]).toEqual([true, 'take']);
    await confirmTake();
    expect(share.senderGone).toBe(false);
  });
});
