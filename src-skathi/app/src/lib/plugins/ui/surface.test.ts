import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Surface, valuesIn, type SurfaceEvent } from './surface.svelte';
import { OP, VALUE, WIRE_MAGIC, WIRE_VERSION } from './wire';

let frames: (() => void)[] = [];
let now = 0;
beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NAMES = ['fp-form', 'fp-input', 'fp-switch', 'input', 'submit', 'name', 'value', 'press', 'fp-button', 'change', 'fp-card', 'fp-grid', 'fp-select', 'choices', 'fp-detail', 'title', 'back', 'id', 'label', 'end', 'action', 'actions', 'fp-spinner', 'fp-progress', 'play', 'menu', 'disabled'];
const text = (s: string) => {
  const out = [s.length];
  for (let i = 0; i < s.length; i += 2) out.push((s.charCodeAt(i) | ((i + 1 < s.length ? s.charCodeAt(i + 1) : 0) << 16)) >>> 0);
  return out;
};
const op = (code: number, id: number, name = '', arg = 0) => [(code | (arg << 8) | (Math.max(0, NAMES.indexOf(name)) << 16)) >>> 0, id];
const el = (id: number, tag: string, parent = 1) => [...op(OP.element, id, tag), parent, 0];
const str = (id: number, name: string, value: string) => [...op(OP.prop, id, name, VALUE.string), ...text(value)];

function made(options: Partial<ConstructorParameters<typeof Surface>[1]> = {}) {
  const sent: SurfaceEvent[] = [];
  const surface = new Surface(7, { plugin: { id: 'p', name: 'P' }, post: (e) => sent.push(e), allowedImage: () => true, ...options });
  let seq = 0;
  const batch = (words: number[]) => new Uint32Array([WIRE_MAGIC + WIRE_VERSION, ++seq, NAMES.length, ...NAMES.flatMap(text), ...words]).buffer;
  return { surface, sent, batch, apply: (...words: number[][]) => surface.apply(batch(words.flat())) };
}

describe('a field', () => {
  function field() {
    const s = made();
    s.apply(el(2, 'fp-input'), op(OP.listen, 2, 'input', 1));
    const node = s.surface.tree.node(2)!;
    return { ...s, node, owned: node.owned! };
  }

  it('keeps every character while the plugin is slow, and sends one at a time, the latest', () => {
    const { sent, owned, apply } = field();
    for (const so of ['a', 'ab', 'abc', 'abcd']) owned.edit(so);
    expect(sent.map((e) => [e.v.value, e.r])).toEqual([['a', 1]]);
    // The plugin answers the first key and writes it back, as a controlled field does.
    apply(op(OP.seen, 2).concat(1), str(2, 'value', 'a'));
    expect(owned.value).toBe('abcd');
    expect(sent.map((e) => [e.v.value, e.r])).toEqual([['a', 1], ['abcd', 4]]);
    apply(op(OP.seen, 2).concat(4), str(2, 'value', 'abcd'));
    expect(owned.value).toBe('abcd');
    expect(sent.length).toBe(2);
  });

  it('is cleared, corrected and set by the plugin once it has heard everything', () => {
    const { owned, apply } = field();
    owned.edit('x1');
    apply(op(OP.seen, 2).concat(1), str(2, 'value', 'x'));
    expect(owned.value).toBe('x');
    owned.edit('');
    apply(str(2, 'value', 'late'));
    expect(owned.value).toBe('');
    apply(op(OP.seen, 2).concat(2));
    apply(str(2, 'value', 'later'));
    expect(owned.value).toBe('later');
  });

  it('is not held by revisions nobody made', () => {
    const { owned, apply } = field();
    apply(op(OP.seen, 2).concat(900), str(2, 'value', 'a'));
    expect(owned.value).toBe('a');
    owned.edit('ab');
    apply(str(2, 'value', ''));
    expect(owned.value).toBe('ab');
  });

  it('was changed only by the viewer: what the plugin puts in is no change of theirs', () => {
    const { owned, apply } = field();
    apply(str(2, 'value', 'A'));
    apply(str(2, 'value', 'B'));
    expect(owned.left()).toBe(false);
    owned.edit('C');
    expect(owned.left()).toBe(true);
    expect(owned.left()).toBe(false);
    owned.edit('CD');
    owned.edit('C');
    expect(owned.left()).toBe(false);
  });

  it('that went sends nothing', () => {
    const { surface, sent, node, owned, apply } = field();
    apply(op(OP.remove, 2));
    owned.edit('a');
    expect(surface.fire(node, 'input', { value: 'a' })).toBe(false);
    expect(sent).toEqual([]);
  });

  it('nobody listens to is still the plugin’s to set', () => {
    const { sent, owned, apply } = field();
    apply(op(OP.listen, 2, 'input', 0));
    owned.edit('abc');
    apply(str(2, 'value', ''));
    expect(sent).toEqual([]);
    expect(owned.value).toBe('');
  });
});

it('a form is sent with what is typed, after the keys that waited', () => {
  const { surface, sent, apply } = made();
  apply(
    el(2, 'fp-form'), op(OP.listen, 2, 'submit', 1),
    el(3, 'fp-input', 2), str(3, 'name', 'address'), op(OP.listen, 3, 'input', 1),
    el(4, 'fp-switch', 2), str(4, 'name', 'more'),
    el(5, 'fp-input', 2), str(5, 'name', '__proto__'),
  );
  const field = surface.tree.node(3)!;
  field.owned!.edit('a');
  field.owned!.edit('ab');
  surface.tree.node(4)!.owned!.edit(true);
  expect(surface.submit(field)).toBe(true);
  expect(sent.map((e) => e.e)).toEqual(['input', 'input', 'submit']);
  const values = sent[2].v.values as Record<string, unknown>;
  expect(Object.entries(values)).toEqual([['address', 'ab'], ['more', true], ['__proto__', '']]);
  expect(valuesIn(surface.tree.node(5)!)).toEqual(Object.create(null));
});

it('a broken stream stops the surface, says so once, and nothing follows', () => {
  const stops: string[] = [];
  const { surface, sent, apply } = made({ onstop: (fault) => stops.push(fault) });
  apply(el(2, 'fp-button'), op(OP.listen, 2, 'press', 1));
  const button = surface.tree.node(2)!;
  surface.apply(new ArrayBuffer(3));
  surface.apply('again');
  expect(surface.stopped?.fault).toBe('batch');
  expect(stops).toEqual(['batch']);
  expect(surface.fire(button, 'press')).toBe(false);
  expect(sent).toEqual([]);
});

describe('a plugin that writes faster than the page draws', () => {
  it('is drawn in order, with room for the page between', () => {
    const { surface, batch } = made();
    const slow = surface.tree.commit.bind(surface.tree);
    surface.tree.commit = () => {
      slow();
      now += 10;
    };
    for (let i = 0; i < 4; i++) surface.apply(batch(el(i + 2, 'fp-button')));
    expect(surface.tree.size).toBe(1);
    // 10 ms of drawing, then 20 of the page's own.
    frames.shift()!();
    expect(surface.tree.size).toBe(1);
    now += 20;
    frames.shift()!();
    expect(surface.tree.size).toBe(2);
    now += 1000;
    frames.shift()!();
    now += 1000;
    frames.shift()!();
    expect(surface.tree.size).toBe(4);
    expect(frames).toEqual([]);
  });

  it('is stopped when too much waits', () => {
    const { surface, batch } = made();
    const slow = surface.tree.commit.bind(surface.tree);
    surface.tree.commit = () => {
      slow();
      now += 10;
    };
    for (let i = 0; i < 300; i++) surface.apply(batch([]));
    expect(surface.stopped?.fault).toBe('flood');
  });
});

it('a choice is kept by the plugin’s own word for it, whatever is in the word', () => {
  const { surface, apply } = made();
  const choices = [{ value: 'a\u202e', label: 'One' }, { value: 'a', label: 'Two' }];
  apply(el(2, 'fp-select'), [...op(OP.prop, 2, 'choices', VALUE.json), ...text(JSON.stringify(choices))], str(2, 'value', 'a\u202e'));
  const node = surface.tree.node(2)!;
  expect((node.props.choices as readonly { value: string }[]).map((c) => c.value)).toEqual(['a\u202e', 'a']);
  expect(node.owned!.value).toBe('a\u202e');
});

it('what follows the view is told when two parts of the page change places, and not two cards', () => {
  const { surface, apply } = made();
  apply(el(2, 'fp-grid'), el(3, 'fp-grid'), el(4, 'fp-card', 2), el(5, 'fp-card', 2));
  // Parts of the page put in may move what follows them: told once for the batch.
  const first = surface.place;
  expect(first).toBe(1);
  apply(op(OP.move, 5).concat(4));
  expect(surface.place).toBe(first);
  apply(op(OP.move, 3).concat(2));
  expect(surface.place).toBe(first + 1);
});

it('the keyboard goes back to what a batch moved, and not from a field the batch gave it to', () => {
  const { surface, apply } = made();
  const focus = vi.fn();
  const had = { tagName: 'BUTTON', focus } as unknown as HTMLElement;
  surface.host = { contains: () => true } as unknown as HTMLElement;
  const doc = document as unknown as { activeElement: unknown };
  const drawn = (then: unknown) => {
    doc.activeElement = had;
    vi.spyOn(surface.tree, 'commit').mockImplementationOnce(() => void (doc.activeElement = then));
    apply();
  };
  drawn(null);
  expect(focus).toHaveBeenCalledTimes(1);
  drawn({ tagName: 'INPUT' });
  expect(focus).toHaveBeenCalledTimes(1);
});

describe('the way back', () => {
  const PLACE = { top: 100, list: -300, left: 0 };
  const detail = (id: number, title: string) => [...el(id, 'fp-detail'), ...str(id, 'title', title), ...str(id, 'back', 'Back'), ...op(OP.listen, id, 'back', 1)];
  const list = (id: number, ...cards: string[]) => [...el(id, 'fp-grid'), ...str(id, 'label', 'All'), ...cards.flatMap((c, i) => [...el(id + 1 + i, 'fp-card', id), ...str(id + 1 + i, 'id', c), ...op(OP.listen, id + 1 + i, 'press', 1)])];

  it('is the detail page’s own, once, and then the player’s again until the page is another', () => {
    const { surface, sent, apply } = made();
    expect(surface.back()).toBe(false);
    apply(detail(2, 'Season'));
    expect(surface.back()).toBe(true);
    expect(sent).toEqual([{ t: 'ev', s: 7, n: 2, e: 'back', v: {} }]);
    expect(surface.back()).toBe(false);
    apply(str(2, 'title', 'Series'));
    expect(surface.back()).toBe(true);
    apply(op(OP.listen, 2, 'back', 0), str(2, 'title', 'Deaf'));
    expect(surface.back()).toBe(false);
    surface.end();
    expect(surface.back()).toBe(false);
  });

  it('is sent at every press of the button in the head, which is told its words', () => {
    const pages: unknown[] = [];
    const turned = vi.fn();
    const { surface, sent, apply } = made({ headed: true, onpage: (p) => pages.push([p.shape, p.back]), onturn: turned });
    apply(list(2, 'a'));
    apply(detail(4, 'Season'));
    expect(turned).toHaveBeenCalledTimes(1);
    expect(surface.back(true) && surface.back(true)).toBe(true);
    expect(surface.back()).toBe(false);
    expect(sent.map((e) => e.e)).toEqual(['back', 'back']);
    // The press led to another title, in the same tag; what its answer adds to the name does not.
    apply(str(4, 'title', 'Series'));
    apply(str(4, 'title', 'Series (1998)'));
    expect(turned).toHaveBeenCalledTimes(2);
    apply(op(OP.remove, 4), op(OP.remove, 2));
    expect(surface.back(true)).toBe(false);
    expect(pages).toEqual([['wide', ''], ['wide', 'Back'], ['wide', 'Back'], ['wide', 'Back'], ['empty', '']]);
  });

  it('takes a title drawn again after a spinner for the same page, and one opened from a list for another', () => {
    const turned = vi.fn();
    const { apply } = made({ headed: true, onturn: turned });
    apply(detail(2, 'River'));
    expect(turned).toHaveBeenCalledTimes(1);
    apply(op(OP.remove, 2), el(3, 'fp-spinner'));
    apply(op(OP.remove, 3), detail(4, 'River'));
    expect(turned).toHaveBeenCalledTimes(1);
    apply(op(OP.remove, 4), el(8, 'fp-progress'));
    apply(op(OP.remove, 8), detail(9, 'River'));
    expect(turned).toHaveBeenCalledTimes(1);
    apply(op(OP.remove, 9), list(10, 'a'));
    apply(op(OP.remove, 10), detail(12, 'River'));
    expect(turned).toHaveBeenCalledTimes(2);
  });

  it('leads to the card that was pressed, by Escape or by the button, and not after the viewer’s own hand', () => {
    vi.useFakeTimers();
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const { surface, apply } = made();
    let id = 2;
    const there = () => {
      apply(list(id, 'a', 'b'));
      expect(surface.open(surface.tree.node(id + 2)!, 1, PLACE)).toBe(true);
      apply(op(OP.remove, id), detail(id + 3, 'B'));
      id += 4;
    };
    const home = () => {
      apply(op(OP.remove, id - 1), list(id, 'a', 'b'));
      const { returning } = surface;
      apply(op(OP.remove, id));
      id += 3;
      return returning;
    };
    there();
    surface.back();
    expect(home()).toMatchObject({ id: 'b', index: 1, place: PLACE });
    there();
    surface.fire(surface.tree.node(id - 1)!, 'back');
    expect(home()).toMatchObject({ id: 'b' });
    // It is held a moment for the sheet to settle, and then let go.
    surface.cameBack();
    vi.advanceTimersByTime(1000);
    expect(surface.returning).toBe(null);

    there();
    surface.back();
    vi.advanceTimersByTime(1);
    win.dispatchEvent(new Event('wheel'));
    expect(home()).toBe(null);
    vi.useRealTimers();
  });

  it('does not lead to a card pressed before another’s play button opened the page', () => {
    const { surface, sent, apply } = made();
    apply(list(2, 'a', 'b'), op(OP.listen, 4, 'play', 1));
    surface.open(surface.tree.node(3)!, 0, PLACE);
    expect(surface.fire(surface.tree.node(4)!, 'play')).toBe(true);
    expect(sent.map((e) => e.e)).toEqual(['press', 'play']);
    apply(op(OP.remove, 2), detail(5, 'B'));
    surface.back();
    apply(op(OP.remove, 5), list(6, 'a', 'b'));
    expect(surface.returning).toBe(null);
  });

  it('is not taken after an action of a title’s page, which is the viewer’s own doing', () => {
    const { surface, sent, apply } = made();
    apply(list(2, 'a'));
    surface.open(surface.tree.node(3)!, 0, PLACE);
    const actions = [{ id: 'like', icon: 'heart', label: 'Favorite' }];
    apply(op(OP.remove, 2), detail(4, 'A'), [...op(OP.prop, 4, 'actions', VALUE.json), ...text(JSON.stringify(actions))], op(OP.listen, 4, 'action', 1));
    surface.back();
    expect(surface.fire(surface.tree.node(4)!, 'action', { id: 'like' })).toBe(true);
    expect(sent.at(-1)).toMatchObject({ n: 4, e: 'action', v: { id: 'like' } });
    apply(op(OP.remove, 4), list(5, 'a'));
    expect(surface.returning).toBe(null);
  });

  it('gives the keyboard to the card, and takes it from nobody', () => {
    const { surface, apply } = made();
    const body = { isConnected: true };
    const page = { activeElement: body as unknown, body, documentElement: {} };
    vi.stubGlobal('document', page);
    const thing = (over = {}) => ({ isConnected: true, matches: () => false, ...over });
    const card = thing({ focus: () => void (page.activeElement = card) }) as unknown as HTMLElement;
    const take = (from: unknown) => {
      page.activeElement = from;
      return surface.takeFocus(card);
    };
    expect(take(body)).toBe(true);
    expect(take(null)).toBe(true);
    expect(take(thing({ isConnected: false }))).toBe(true);
    expect(take(card)).toBe(true);
    expect(take(thing())).toBe(false);
    expect(surface.takeFocus(null)).toBe(false);
    // The sheet itself had it when they went back; a search field keeps it all the same.
    for (const [field, taken] of [[false, true], [true, false]] as const) {
      const had = thing({ matches: () => field });
      const id = field ? 20 : 10;
      apply(list(id, 'a'));
      surface.open(surface.tree.node(id + 1)!, 0, PLACE);
      apply(op(OP.remove, id), detail(id + 2, 'A'));
      page.activeElement = had;
      surface.back();
      expect(take(had)).toBe(taken);
      apply(op(OP.remove, id + 2));
    }
  });
});

describe('a card’s own menu', () => {
  const items = [{ id: 'site', label: 'Open on the site', icon: 'external' }, { id: 'list', label: 'Add to a list' }];
  const json = (id: number, name: string, value: unknown) => [...op(OP.prop, id, name, VALUE.json), ...text(JSON.stringify(value))];
  /** A grid with one card that offers `items`, and hears `menu`. */
  function card() {
    const s = made();
    s.apply(el(2, 'fp-grid'), el(3, 'fp-card', 2), str(3, 'title', 'The General'), json(3, 'menu', items), op(OP.listen, 3, 'press', 1), op(OP.listen, 3, 'menu', 1));
    return { ...s, node: s.surface.tree.node(3)! };
  }

  it('sends the item chosen, by its id, as an event of the card', () => {
    const { surface, sent, node } = card();
    expect(surface.menu(node, 'site')).toBe(true);
    expect(sent).toEqual([{ t: 'ev', s: 7, n: 3, e: 'menu', v: { id: 'site' } }]);
  });

  it('sends nothing the card does not offer now: an item it took away, a card disabled, deaf to it or gone', () => {
    const { surface, sent, node, apply } = card();
    expect(surface.menu(node, 'elsewhere')).toBe(false);
    apply(json(3, 'menu', items.slice(1)));
    expect(surface.menu(node, 'site')).toBe(false);
    expect(surface.menu(node, 'list')).toBe(true);
    apply(op(OP.prop, 3, 'disabled', VALUE.true));
    expect(surface.menu(node, 'list')).toBe(false);
    apply(op(OP.unprop, 3, 'disabled'), op(OP.listen, 3, 'menu', 0));
    expect(surface.menu(node, 'list')).toBe(false);
    apply(op(OP.listen, 3, 'menu', 1), op(OP.remove, 3));
    expect(surface.menu(node, 'list')).toBe(false);
    expect(sent.map((e) => e.v)).toEqual([{ id: 'list' }]);
  });
});
