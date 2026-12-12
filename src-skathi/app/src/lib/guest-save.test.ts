import { describe, expect, it } from 'vitest';
import { applyChange, changesBetween, type Change } from './guest-save';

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

  it('leaves out what a window keeps to itself and what was written again the same', () => {
    const before = m({ 'frameplayer.window': '{"x":1}', prefs: '{"a":1}' });
    const now = m({ 'frameplayer.window': '{"x":40}', prefs: '{ "a": 1 }', 'frameplayer.resume': '{}' });
    expect(changesBetween(before, now)).toEqual([]);
  });

  it('starts a store the copy did not have from its entries', () => {
    expect(changesBetween(m({}), m({ titles: '{"a":"A"}' }))).toEqual([{ k: 'titles', e: { a: 'A' }, r: [] }]);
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
