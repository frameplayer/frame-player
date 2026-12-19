import { describe, expect, it } from 'vitest';
import form from './recorded/form.json';
import library from './recorded/library.json';
import { GLYPH, LIMITS } from './schema';
import { UiTree, type UiNode } from './tree.svelte';
import { OP, readBatch, ROOT_ID, VALUE, WIRE_MAGIC, WIRE_VERSION, WireError } from './wire';

/// The streams are written by `plugin-kit/scripts/record.mjs` from real components.
const RECORDED = { form, library };
const bytes = (text: string): ArrayBuffer => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
const tree = () => new UiTree((url) => url.startsWith('https://films.example/'));

function outline(node: UiNode, pad = ''): string[] {
  return node.kids.flatMap((kid) => {
    if (kid.tag === null) return kid.text.trim() ? [`${pad}"${kid.text.trim()}"`] : [];
    const props: Record<string, unknown> = { ...kid.props };
    if (kid.owned) props[kid.ownedName as string] = kid.owned.value;
    const named = Object.entries(props)
      .filter(([, v]) => v !== '' && v !== false)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => ` ${k}=${JSON.stringify(v)}`);
    const hears = kid.listens.size ? ` (${[...kid.listens].sort().join(' ')})` : '';
    return [`${pad}${kid.tag}${named.join('')}${hears}`, ...outline(kid, `${pad}  `)];
  });
}

/** Holds whatever came: the links agree with each other, the count with what is reachable, the limits hold. */
function sound(t: UiTree) {
  let n = 0;
  const walk = (node: UiNode, depth: number) => {
    if (depth > LIMITS.depth) throw new Error(`depth ${depth}`);
    let last: UiNode | null = null;
    for (let kid = node.first; kid; kid = kid.next) {
      if (++n > LIMITS.nodes) throw new Error('more than may be, or a circle');
      if (kid.parent !== node || kid.prev !== last || !kid.live || t.node(kid.id) !== kid) throw new Error(`node ${kid.id}`);
      walk(kid, depth + 1);
      last = kid;
    }
    if (node.last !== last) throw new Error(`the end of ${node.id}`);
  };
  walk(t.root, 0);
  if (n !== t.size) throw new Error(`${t.size} counted, ${n} there`);
}

/** Reads like the page does: until the first fault. Anything else thrown fails the test. */
function feed(t: UiTree, batches: readonly unknown[]): string | null {
  for (const [i, batch] of batches.entries()) {
    try {
      readBatch(batch, i + 1, t);
    } catch (error) {
      if (!(error instanceof WireError)) throw error;
      return error.fault;
    }
    t.commit();
  }
  return null;
}

/** A batch by hand: names, then the words of its operations. */
function batch(names: string[], words: number[], seq = 1): ArrayBuffer {
  const out = [WIRE_MAGIC + WIRE_VERSION, seq, names.length];
  for (const name of names) out.push(...text(name));
  out.push(...words);
  return new Uint32Array(out).buffer;
}
function text(s: string): number[] {
  const out = [s.length];
  for (let i = 0; i < s.length; i += 2) out.push((s.charCodeAt(i) | ((i + 1 < s.length ? s.charCodeAt(i + 1) : 0) << 16)) >>> 0);
  return out;
}
const op = (code: number, id: number, name = 0, arg = 0) => [(code | (arg << 8) | (name << 16)) >>> 0, id];
const stack = (id: number, parent = ROOT_ID, before = 0) => [...op(OP.element, id), parent, before];

/// Repeatable: a failure names its seed.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

describe('recorded streams', () => {
  for (const [name, r] of Object.entries(RECORDED)) {
    it(`${name} is drawn as it was`, () => {
      const t = tree();
      expect(feed(t, r.batches.map(bytes))).toBe(null);
      expect(outline(t.root)).toEqual(r.drawn);
      expect(t.size).toBe(r.nodes);
      expect([...t.dropped]).toEqual([]);
      sound(t);
    });
  }
});

describe('a hostile stream', () => {
  const cases: [string, string, unknown[]][] = [
    ['not a buffer', 'batch', ['text']],
    ['a typed array', 'batch', [new Uint32Array(4)]],
    ['an empty one', 'batch', [new ArrayBuffer(0)]],
    ['half a word', 'batch', [new ArrayBuffer(14)]],
    ['too large', 'batch', [new ArrayBuffer(LIMITS.batchBytes + 4)]],
    ['another version', 'version', [new Uint32Array([WIRE_MAGIC + 2, 1, 0]).buffer]],
    ['a batch twice', 'order', [batch([], []), batch([], [])]],
    ['a batch missing', 'order', [batch([], []), batch([], [], 3)]],
    ['more names than there may be', 'malformed', [new Uint32Array([WIRE_MAGIC + 1, 1, 0xffffffff]).buffer]],
    ['names past the end', 'malformed', [new Uint32Array([WIRE_MAGIC + 1, 1, 9]).buffer]],
    ['a huge string', 'string', [batch(['fp-text'], [...op(OP.element, 2), 1, 0, ...op(OP.text, 3), 2, 0, 0xffffffff])]],
    ['a string past the end', 'malformed', [batch(['fp-text'], [...op(OP.element, 2), 1, 0, ...op(OP.text, 3), 2, 0, 100, 0])]],
    ['an unknown code', 'malformed', [batch([], op(200, 2))]],
    ['an unknown value type', 'malformed', [batch(['fp-stack'], [...stack(2), ...op(OP.prop, 2, 0, 99)])]],
    ['a name that is not there', 'malformed', [batch([], [...op(OP.element, 2, 7), 1, 0])]],
    ['an id used again while alive', 'tree', [batch(['fp-stack'], [...stack(2), ...stack(2)])]],
    ['an id used again after it went', 'tree', [batch(['fp-stack'], [...stack(2), ...op(OP.remove, 2), ...stack(2)])]],
    ['an id out of order', 'tree', [batch(['fp-stack'], [...stack(9), ...stack(8)])]],
    ['the surface as a new node', 'tree', [batch(['fp-stack'], stack(ROOT_ID))]],
    ['a node inside itself', 'tree', [batch(['fp-stack'], stack(2, 2))]],
    ['a node before itself', 'tree', [batch(['fp-stack'], stack(2, 1, 2))]],
    ['an unknown parent', 'tree', [batch(['fp-stack'], stack(2, 77))]],
    ['a parent that went', 'tree', [batch(['fp-stack'], [...stack(2), ...stack(3, 2), ...op(OP.remove, 2), ...stack(4, 3)])]],
    ['before a node of another parent', 'tree', [batch(['fp-stack'], [...stack(2), ...stack(3, 2), ...stack(4, 1, 3)])]],
    ['moved into another parent', 'tree', [batch(['fp-stack'], [...stack(2), ...stack(3, 2), ...op(OP.move, 2), 3])]],
    ['the surface removed', 'tree', [batch([], op(OP.remove, ROOT_ID))]],
    ['the surface moved', 'tree', [batch([], [...op(OP.move, ROOT_ID), 0])]],
    ['removed twice', 'tree', [batch(['fp-stack'], [...stack(2), ...op(OP.remove, 2), ...op(OP.remove, 2)])]],
    ['a child of a text', 'tree', [batch(['fp-text'], [...op(OP.element, 2), 1, 0, ...op(OP.text, 3), 2, 0, 0, ...stack(4, 3)])]],
    ['the text of a tag', 'tree', [batch(['fp-stack'], [...stack(2), ...op(OP.setText, 2), 0])]],
    ['too deep', 'depth', [batch(['fp-stack'], Array.from({ length: 70 }, (_, i) => stack(i + 2, i + 1)).flat())]],
    ['too many', 'nodes', [batch(['fp-stack'], Array.from({ length: LIMITS.nodes + 1 }, (_, i) => stack(i + 2)).flat())]],
  ];
  for (const [what, fault, batches] of cases) {
    it(`${what}: stops, ${fault}`, () => {
      const t = tree();
      expect(feed(t, batches)).toBe(fault);
      sound(t);
    });
  }

  it('the path data of a drawing in shapes counts as text, as far in as it stands', () => {
    const glyph = [{ d: 'M0 0h9', fill: '#fa320a' }, { d: 'M1 1h9' }];
    const s = tree();
    for (const [i, [tag, prop, value, units]] of ([
      ['fp-button', 'glyph', glyph, 19],
      ['fp-card', 'marks', [{ text: '95%', glyph }], 22],
      ['fp-detail', 'facts', ['1963', { text: '95%', glyph }], 26],
      ['fp-detail', 'actions', [{ id: 'a', label: 'b', glyph }], 21],
    ] as const).entries()) {
      const id = 2 + i;
      s.element(id, tag, ROOT_ID, 0);
      s.prop(id, prop, value);
      expect(s.node(id)!.units).toBe(units);
      s.unprop(id, prop);
      expect(s.node(id)!.units).toBe(0);
    }
  });

  it('more text than a surface may hold stops it, wherever it stands, and what goes makes room', () => {
    const long = 'x'.repeat(LIMITS.stringUnits);
    const full = LIMITS.textUnits / LIMITS.stringUnits;
    const t = tree();
    t.element(2, 'fp-text', ROOT_ID, 0);
    for (let i = 0; i < full; i++) t.text(3 + i, long, 2, 0);
    // The same again in place of itself, and one for another.
    t.setText(3, long);
    t.remove(4);
    t.text(1000, long, 2, 0);
    expect(() => t.text(1001, 'x', 2, 0)).toThrow(WireError);

    for (const [tag, prop, value] of [['fp-detail', 'text', long], ['fp-card', 'marks', [{ text: '7', glyph: `M${'0'.repeat(GLYPH.max - 1)}`, label: 'IMDb' }]], ['fp-input', 'value', long], ['fp-select', 'choices', [{ value: 'a', label: 'b'.repeat(99) }]]] as const) {
      const s = tree();
      let id = 1;
      const fill = () => {
        // A prop set again is not counted twice, nor one taken away.
        for (let i = 0; i < 3; i++) s.element(++id, tag, ROOT_ID, 0), s.prop(id, prop, value), s.prop(id, prop, value);
        s.unprop(id, prop);
      };
      fill();
      const one = s.node(2)!.units;
      expect(one).toBe(tag === 'fp-select' ? 100 : tag === 'fp-detail' ? 4000 : tag === 'fp-card' ? 1 + GLYPH.max + 4 : 4096);
      expect(s.node(4)!.units).toBe(0);
      s.remove(2);
      s.remove(3);
      s.element(++id, 'fp-text', ROOT_ID, 0);
      const room = id;
      for (let i = 0; i < full; i++) s.text(++id, long, room, 0);
      s.element(++id, tag, ROOT_ID, 0);
      expect(() => s.prop(id, prop, value), tag).toThrow(WireError);
    }
  });

  it('what is unknown is counted and not drawn, and nothing of an object is reached through a name', () => {
    const t = tree();
    const names = ['script', 'fp-stack', 'style', '__proto__', 'constructor', 'onclick', 'fp-card', 'fp-text'];
    const value = (id: number, name: number) => [...op(OP.prop, id, name, VALUE.string), ...text('x')];
    const words = [
      ...[...op(OP.element, 2, 0), 1, 0], ...value(2, 2),
      ...[...op(OP.element, 3, 1), 1, 0], ...value(3, 2), ...value(3, 3), ...value(3, 4), ...op(OP.listen, 3, 5, 1),
      ...[...op(OP.element, 4, 4), 3, 0], ...[...op(OP.element, 5, 3), 3, 0], ...[...op(OP.element, 6, 6), 3, 0],
      // A tag that is drawn, inside one that is not.
      ...[...op(OP.element, 7, 7), 2, 0],
    ];
    expect(feed(t, [batch(names, words)])).toBe(null);
    expect(outline(t.root)).toEqual(['fp-stack']);
    expect([...t.dropped.keys()]).toEqual([
      'tag script', 'prop fp-stack.style', 'prop fp-stack.__proto__', 'prop fp-stack.constructor',
      'event fp-stack.onclick', 'tag constructor', 'tag __proto__', 'fp-card in fp-stack',
    ]);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('a text loses its broken surrogates, its controls and its reversals; a picture elsewhere is not shown', () => {
    const t = tree();
    const words = [
      ...[...op(OP.element, 2), 1, 0], ...op(OP.text, 3), 2, 0, ...text('a\ud800b‮c\u0000d\ne'),
      ...[...op(OP.element, 4, 1), 1, 0], ...op(OP.prop, 4, 2, VALUE.string), ...text('https://elsewhere.example/a.png'),
    ];
    expect(feed(t, [batch(['fp-text', 'fp-image', 'src'], words)])).toBe(null);
    expect(outline(t.root)).toEqual(['fp-text', '  "a�bcd\ne"', 'fp-image']);
    expect(t.dropped.get('value of fp-image.src')).toBe(1);
  });

  it('JSON that is none, or is deep, is no value', () => {
    const t = tree();
    const json = (s: string) => [...op(OP.prop, 2, 1, VALUE.json), ...text(s)];
    const words = [...op(OP.element, 2), 1, 0, ...json('{'), ...json('['.repeat(30_000)), ...json('{"length":4000000000}'), ...json('[{"value":"a","label":"A","__proto__":{"b":1}},{"value":"a","label":"again"},5,null]')];
    expect(feed(t, [batch(['fp-tabs', 'choices'], words)])).toBe(null);
    expect(outline(t.root)).toEqual(['fp-tabs choices=[{"value":"a","label":"A"}]']);
  });
});

describe('fuzz', () => {
  it('random words', () => {
    let read = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const r = random(seed);
      const words = Array.from({ length: Math.floor(r() * 60) }, () => {
        const kind = r();
        // Small numbers more often than not: they are the ones that mean something here.
        return kind < 0.6 ? Math.floor(r() * 12) : kind < 0.8 ? Math.floor(r() * 70_000) : Math.floor(r() * 4294967296);
      });
      const t = tree();
      if (feed(t, [batch(['fp-stack', 'fp-text', 'title', 'fp-grid', 'fp-card'], words)]) === null) read++;
      sound(t);
    }
    expect(read).toBeLessThan(3000);
  });

  it('random operations that are well formed', () => {
    const tags = ['fp-stack', 'fp-text', 'fp-input', 'fp-grid', 'fp-card', 'fp-tabs', 'nothing', 'value', 'input'];
    const faults = new Set<string | null>();
    for (let seed = 1; seed <= 2000; seed++) {
      const r = random(seed);
      const n = (max: number) => Math.floor(r() * max);
      let id = 1;
      const words: number[] = [];
      for (let i = 0; i < 120; i++) {
        // Nearly always an id that was given once, alive or not.
        const some = () => (r() < 0.02 ? n(4294967296) : 1 + n(id + 1));
        const what = n(12);
        if (what < 5) words.push(...op(OP.element, ++id, n(tags.length)), r() < 0.7 ? 1 : some(), r() < 0.8 ? 0 : some());
        else if (what < 6) words.push(...op(OP.text, ++id), some(), 0, ...text('abc'));
        else if (what < 8) words.push(...op(OP.prop, r() < 0.9 ? id : some(), n(tags.length), VALUE.string), ...text('x'.repeat(n(9))));
        else if (what < 9) words.push(...op(OP.listen, id, n(tags.length), n(2)));
        else if (what < 10) words.push(...op(OP.seen, id), n(5));
        else if (what < 11) words.push(...op(OP.move, id), r() < 0.9 ? 0 : some());
        else if (r() < 0.5) words.push(...op(OP.remove, id));
      }
      const t = tree();
      faults.add(feed(t, [batch(tags, words)]));
      sound(t);
      outline(t.root);
    }
    expect([...faults].every((f) => f === null || f === 'tree')).toBe(true);
  });

  for (const [name, recorded] of Object.entries(RECORDED)) {
    it(`${name}, with words changed, cut, doubled and batches swapped`, () => {
      const good = recorded.batches.map(bytes);
      const faults = new Map<string | null, number>();
      for (let seed = 1; seed <= 1500; seed++) {
        const r = random(seed);
        const n = (max: number) => Math.floor(r() * max);
        const batches = good.slice();
        const at = n(batches.length);
        const words = [...new Uint32Array(batches[at])];
        for (let i = 0; i <= n(3); i++) {
          const w = n(words.length);
          const kind = n(5);
          if (kind === 0) words[w] = n(4294967296);
          else if (kind === 1) words[w] = (words[w] ^ (1 << n(32))) >>> 0;
          else if (kind === 2) words[w] = n(40);
          else if (kind === 3) words.splice(w, 1 + n(6));
          else words.splice(w, 0, ...words.slice(w, w + n(12)));
        }
        batches[at] = new Uint32Array(words).buffer;
        if (n(10) === 0) batches.reverse();
        const t = tree();
        const fault = feed(t, batches);
        faults.set(fault, (faults.get(fault) ?? 0) + 1);
        sound(t);
        outline(t.root);
      }
      expect(faults.size).toBeGreaterThan(3);
    });
  }
});
