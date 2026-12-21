import { describe, expect, it } from 'vitest';
import { applyChange, changesBetween, changesFromEither, GuestValues, type Change } from './guest-save';

function storageOf(entries: Record<string, string>): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as Storage;
}

const m = (o: Record<string, string>) => new Map(Object.entries(o));
const all = () => true;

describe('what an additional window changed', () => {
  it('is the entries of a store, not the store', () => {
    const before = m({ positions: JSON.stringify({ a: { pos: 1 }, b: { pos: 2 } }) });
    const now = m({ positions: JSON.stringify({ b: { pos: 5 }, c: { pos: 3 } }) });
    expect(changesBetween(before, now)).toEqual([{ k: 'positions', e: { b: { pos: 5 }, c: { pos: 3 } }, r: ['a'] }]);
  });

  it('is a whole value for a string or a list, and a removal for a key that went', () => {
    const before = m({ 'frameplayer.volume': '70', links: '["a"]', gone: '1' });
    const now = m({ 'frameplayer.volume': '40', links: '["a","b"]' });
    expect(changesBetween(before, now)).toEqual([
      { k: 'frameplayer.volume', v: '40' },
      { k: 'links', v: '["a","b"]' },
      { k: 'gone', v: null },
    ]);
  });

  it('is the picks of the look made since, put after what the other window has', () => {
    const look = (o: object) => m({ 'frameplayer.appearance': JSON.stringify({ v: 2, ...o }) });
    // The density picked again: no value differs, and the last pick is another one.
    const was = { density: 'compact', preview: 'overlap' };
    const again = changesBetween(look(was), look({ preview: 'overlap', density: 'compact' }));
    expect(again).toEqual([{ k: 'frameplayer.appearance', e: { density: 'compact' }, r: [], o: true }]);
    // The first player has picked a theme since: it stays, and the guest's pick is the last.
    const storage = storageOf({ 'frameplayer.appearance': JSON.stringify({ v: 2, ...was, theme: 'matte' }) });
    applyChange(storage, again[0], all);
    expect(storage.getItem('frameplayer.appearance')).toBe('{"v":2,"preview":"overlap","theme":"matte","density":"compact"}');
    // A pick changed, one dropped, the others where they were.
    expect(changesBetween(look({ ...was, theme: 'matte' }), look({ preview: 'overlap', theme: 'glass' }))).toEqual([
      { k: 'frameplayer.appearance', e: { theme: 'glass' }, r: ['density'], o: true },
    ]);
    // Between two things the first player may have, what is sent is the longer end, in order.
    const now = look({ theme: 'matte', ...was });
    const longer = [{ k: 'frameplayer.appearance', e: { theme: 'matte', ...was }, r: [], o: true }];
    expect(JSON.stringify(changesFromEither(look(was), [look({ theme: 'matte' })], now))).toBe(JSON.stringify(longer));
    expect(JSON.stringify(changesFromEither(look({ theme: 'matte' }), [look(was)], now))).toBe(JSON.stringify(longer));
  });

  it('leaves out what a window keeps to itself and what was written again the same', () => {
    const before = m({ 'frameplayer.window': '{"x":1}', prefs: '{"a":1}' });
    const now = m({ 'frameplayer.window': '{"x":40}', prefs: '{ "a": 1 }', 'frameplayer.resume': '{}' });
    expect(changesBetween(before, now)).toEqual([]);
  });

  it('starts a store the copy did not have from its entries', () => {
    expect(changesBetween(m({}), m({ titles: '{"a":"A"}' }))).toEqual([{ k: 'titles', e: { a: 'A' }, r: [] }]);
  });
});

describe('a store that was a list in an older version and is a map now', () => {
  it('travels as its entries, so each is judged, and never whole', () => {
    const before = m({ subs: '["/private/a.srt"]' });
    const now = m({ subs: JSON.stringify({ '/private/a.mkv': ['a.srt'], '/films/b.mkv': ['b.srt'] }) });
    const changes = changesBetween(before, now);
    expect(changes).toEqual([{ k: 'subs', e: { '/private/a.mkv': ['a.srt'], '/films/b.mkv': ['b.srt'] }, r: [] }]);
    // The first player still has the list, and has excluded the folder since.
    const storage = storageOf({ subs: '["/private/a.srt"]' });
    applyChange(storage, changes[0], (_key, id) => id !== '' && !id.startsWith('/private'));
    expect(JSON.parse(storage.getItem('subs')!)).toEqual({ '/films/b.mkv': ['b.srt'] });
  });

  it('is refused whole by a player whose rules have nothing to judge it by', () => {
    const storage = storageOf({});
    expect(applyChange(storage, { k: 'subs', v: '{"/private/a.mkv":["a.srt"]}' }, (_key, id) => id !== '')).toBe(false);
    expect(storage.getItem('subs')).toBeNull();
  });
});

describe('a value changed back while a send is under way', () => {
  it('is sent again, since the first player may have what that send carried', () => {
    const sure = m({ 'frameplayer.volume': '70', prefs: '{"a":1}' });
    const flying = m({ 'frameplayer.volume': '40', prefs: '{"a":1,"b":2}' });
    const now = m({ 'frameplayer.volume': '70', prefs: '{"a":1}' });
    expect(changesBetween(sure, now)).toEqual([]);
    expect(changesFromEither(sure, [flying], now)).toEqual([
      { k: 'frameplayer.volume', v: '70' },
      { k: 'prefs', e: {}, r: ['b'] },
    ]);
  });

  it('joins what differs from either, entry by entry', () => {
    const sure = m({ prefs: '{"a":1}' });
    const flying = m({ prefs: '{"a":2,"b":2}' });
    const now = m({ prefs: '{"a":3}' });
    expect(changesFromEither(sure, [flying], now)).toEqual([{ k: 'prefs', e: { a: 3 }, r: ['b'] }]);
    expect(changesFromEither(sure, [], now)).toEqual([{ k: 'prefs', e: { a: 3 }, r: [] }]);
  });
});

describe('sends that were not answered', () => {
  it('are each remembered until one is: a value put back is sent, however many tries later', () => {
    const sure = m({ 'frameplayer.volume': '70' });
    const first = m({ 'frameplayer.volume': '40' });
    const second = m({ 'frameplayer.volume': '70', 'frameplayer.loop': '1' });
    const now = m({ 'frameplayer.volume': '70', 'frameplayer.loop': '1' });
    expect(changesFromEither(sure, [first, second], now)).toEqual([
      { k: 'frameplayer.loop', v: '1' },
      { k: 'frameplayer.volume', v: '70' },
    ]);
  });

  it('join the changes to the history rules: a folder either may have excluded is removed', () => {
    const rules = (excluded: string[]) => m({ 'frameplayer.history': JSON.stringify({ enabled: true, excluded }) });
    expect(changesFromEither(rules([]), [rules(['/a'])], rules(['/b']))).toEqual([
      { k: 'frameplayer.history', p: { add: ['/b'], del: ['/a'], set: {} } },
    ]);
  });

  it('carry the allowed folders and the links switch, only when they changed', () => {
    const rules = (allowed: string[], allowLinks = false) =>
      m({ 'frameplayer.history': JSON.stringify({ enabled: true, excluded: [], allowed, allowLinks }) });
    expect(changesFromEither(rules(['/a']), [rules(['/a', '/c'])], rules(['/b'], true))).toEqual([
      { k: 'frameplayer.history', p: { add: [], del: [], allowAdd: ['/b'], allowDel: ['/a', '/c'], set: { allowLinks: true } } },
    ]);
  });
});

describe('what the first player keeps of it', () => {
  it('changes the entries named and leaves the others as they are now', () => {
    const storage = storageOf({ positions: JSON.stringify({ b: { pos: 2 }, d: { pos: 9 } }) });
    const change: Change = { k: 'positions', e: { b: { pos: 5 }, c: { pos: 3 } }, r: ['a', 'd'] };
    expect(applyChange(storage, change, all)).toBe(true);
    expect(JSON.parse(storage.getItem('positions')!)).toEqual({ b: { pos: 5 }, c: { pos: 3 } });
  });

  it('refuses an entry its own rules do not keep, and a removal is not theirs to refuse', () => {
    const storage = storageOf({ positions: JSON.stringify({ old: { pos: 1 } }) });
    const keeps = (_key: string, id: string) => !id.startsWith('/private/');
    const change: Change = { k: 'positions', e: { '/private/x.mkv': { pos: 1 }, '/films/y.mkv': { pos: 2 } }, r: ['old'] };
    applyChange(storage, change, keeps);
    expect(JSON.parse(storage.getItem('positions')!)).toEqual({ '/films/y.mkv': { pos: 2 } });
  });

  it('writes nothing for entries all refused, and never a key a window keeps to itself', () => {
    const storage = storageOf({});
    expect(applyChange(storage, { k: 'positions', e: { a: 1 }, r: [] }, () => false)).toBe(false);
    expect(applyChange(storage, { k: 'frameplayer.window', v: '{}' }, all)).toBe(false);
    expect(storage.length).toBe(0);
  });

  it('puts a whole value in place and removes a key', () => {
    const storage = storageOf({ 'frameplayer.volume': '70', gone: '1' });
    applyChange(storage, { k: 'frameplayer.volume', v: '40' }, all);
    applyChange(storage, { k: 'gone', v: null }, all);
    expect(storage.getItem('frameplayer.volume')).toBe('40');
    expect(storage.getItem('gone')).toBeNull();
  });
});

describe('the history\'s rules changed in an additional window', () => {
  const rules = (o: object) => m({ 'frameplayer.history': JSON.stringify(o) });

  it('travel as what was added, removed and set, not as the list', () => {
    const before = rules({ enabled: true, excluded: ['/a', '/b'] });
    const now = rules({ enabled: true, excluded: ['/b', '/c'], seenLimit: 50 });
    expect(changesBetween(before, now)).toEqual([
      { k: 'frameplayer.history', p: { add: ['/c'], del: ['/a'], set: { seenLimit: 50 } } },
    ]);
  });

  it('are nothing to send when written again the same, and are never written as a value', () => {
    expect(changesBetween(rules({ enabled: true, excluded: [] }), rules({ excluded: [], enabled: true }))).toEqual([]);
    const storage = storageOf({});
    expect(applyChange(storage, { k: 'frameplayer.history', p: { add: ['/c'], del: [], set: {} } }, all)).toBe(false);
    expect(storage.length).toBe(0);
  });
});

describe('a setting a guest changed, against the memory of the window that keeps it', () => {
  it('stands again after that window writes its preferences whole for another field', () => {
    const held = new GuestValues();
    const before = JSON.stringify({ wheelStep: 5, speedMod: 1 });
    held.note({ k: 'frameplayer.seek', e: { wheelStep: 10 }, r: [] }, before);
    // The window changes speedMod and writes what it has in memory: wheelStep as it was.
    const stands = held.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5, speedMod: 2 }));
    expect(JSON.parse(stands!)).toEqual({ wheelStep: 10, speedMod: 2 });
    // …and again at its next write, for as long as its memory has the old value.
    expect(JSON.parse(held.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5, speedMod: 3 }))!)).toEqual({ wheelStep: 10, speedMod: 3 });
  });

  it('stands when the storage had no such setting and the window writes its default with another field', () => {
    for (const before of [null, JSON.stringify({ speedMod: 1 })]) {
      const values = new GuestValues();
      values.note({ k: 'frameplayer.seek', e: { wheelStep: 10 }, r: [] }, before);
      // The window's memory has the default, 5, and it changes another field.
      const kept = values.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5, speedMod: 2 }));
      expect(JSON.parse(kept!)).toEqual({ wheelStep: 10, speedMod: 2 });
      // Again the same: still the guest's. Then a change of the setting itself is the later one.
      expect(JSON.parse(values.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5, speedMod: 3 }))!).wheelStep).toBe(10);
      expect(values.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 7, speedMod: 3 }))).toBeUndefined();
    }
  });

  it('gives way to a change of the same setting in that window, for good', () => {
    const held = new GuestValues();
    held.note({ k: 'frameplayer.seek', e: { wheelStep: 10 }, r: [] }, JSON.stringify({ wheelStep: 5 }));
    expect(held.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 7 }))).toBeUndefined();
    expect(held.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5 }))).toBeUndefined();
  });

  it('holds a whole value and a removal the same way', () => {
    const held = new GuestValues();
    held.note({ k: 'frameplayer.volume', v: '40' }, '70');
    expect(held.reassert('frameplayer.volume', '70')).toBe('40');
    expect(held.reassert('frameplayer.volume', '40')).toBeUndefined();
    expect(held.reassert('frameplayer.volume', '55')).toBeUndefined();
    expect(held.reassert('frameplayer.volume', '70')).toBeUndefined();
    held.note({ k: 'frameplayer.loop', v: null }, 'on');
    expect(held.reassert('frameplayer.loop', 'on')).toBeNull();
    held.note({ k: 'prefs', e: {}, r: ['old'] }, JSON.stringify({ old: 1, kept: 2 }));
    expect(JSON.parse(held.reassert('prefs', JSON.stringify({ old: 1, kept: 3 }))!)).toEqual({ kept: 3 });
  });

  it('gives way for good once that window writes the guest\'s value itself', () => {
    // A guest turns something off; this window, still showing it on, turns it off and on again.
    const held = new GuestValues();
    held.note({ k: 'frameplayer.hatOff', v: '2026' }, null);
    expect(held.reassert('frameplayer.hatOff', '2026')).toBeUndefined();
    expect(held.reassert('frameplayer.hatOff', null)).toBeUndefined();
    const prefs = new GuestValues();
    prefs.note({ k: 'frameplayer.seek', e: { wheelStep: 10 }, r: [] }, JSON.stringify({ wheelStep: 5 }));
    expect(prefs.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 10 }))).toBeUndefined();
    expect(prefs.reassert('frameplayer.seek', JSON.stringify({ wheelStep: 5 }))).toBeUndefined();
  });

  it('remembers the value the window had before the first of several changes', () => {
    const held = new GuestValues();
    held.note({ k: 'frameplayer.volume', v: '40' }, '70');
    held.note({ k: 'frameplayer.volume', v: '30' }, '40');
    expect(held.reassert('frameplayer.volume', '70')).toBe('30');
  });
});
