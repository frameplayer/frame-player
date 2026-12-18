import { describe, expect, it } from 'vitest';
import { UiTree } from './tree.svelte';
import { cardWith, detailIn, detailWithBack, turnedTo, WayBack, type Place } from './way-back';

const PLACE: Place = { top: 120, list: -900, left: 0 };

/** A page written as `tag` with its props and what is in it, in place of what there was. */
type Part = [tag: string, props: Record<string, unknown>, kids?: Part[]];
function surface() {
  const tree = new UiTree(() => true);
  let id = 1;
  const add = ([tag, props, kids = []]: Part, parent: number) => {
    const me = ++id;
    tree.element(me, tag, parent, 0);
    for (const [name, value] of Object.entries(props)) name === 'onback' ? tree.listen(me, 'back', true) : tree.prop(me, name, value);
    for (const kid of kids) add(kid, me);
  };
  const way = new WayBack();
  const node = (tag: string, test: (n: ReturnType<typeof all>[number]) => boolean = () => true) => all().find((n) => n.tag === tag && test(n))!;
  const all = () => {
    const out: NonNullable<ReturnType<typeof tree.node>>[] = [];
    for (let i = 2; i <= id; i++) {
      const n = tree.node(i);
      if (n) out.push(n);
    }
    return out;
  };
  return {
    tree,
    way,
    node,
    add: (part: Part, parent = 1) => (add(part, parent), way.arrived(tree.root)),
    /** The whole surface drawn anew. */
    show(...parts: Part[]) {
      for (let kid = tree.root.first; kid; kid = tree.root.first) tree.remove(kid.id);
      for (const part of parts) add(part, 1);
      tree.commit();
      return way.arrived(tree.root);
    },
    press(card: string, index = 0) {
      way.opened(node('fp-card', (n) => n.held('id') === card), index, PLACE);
    },
    back() {
      const detail = detailWithBack(tree.root)!;
      if (way.asked(detail)) return false;
      way.left(detail);
      return true;
    },
  };
}
const card = (id: string | null): Part => ['fp-card', id === null ? { title: 'x' } : { id, title: id }];
const grid = (label: string, ...ids: (string | null)[]): Part => ['fp-grid', { label }, ids.map(card)];
const shelf = (title: string, ...ids: string[]): Part => ['fp-shelf', { title }, ids.map(card)];
const detail = (title: string, ...kids: Part[]): Part => ['fp-detail', { title, back: 'Back', onback: true }, kids];

describe('the page Escape goes back from', () => {
  it('is the innermost detail page that offers a way back and hears it', () => {
    const s = surface();
    s.show(grid('All', 'a'));
    expect(detailWithBack(s.tree.root)).toBe(null);
    s.show(detail('Series', ['fp-stack', {}, [detail('Season')]]), ['fp-detail', { title: 'No way back' }]);
    expect(detailWithBack(s.tree.root)?.held('title')).toBe('Season');
    // The button is there, and nobody listens to it.
    s.show(['fp-detail', { title: 'Deaf', back: 'Back' }], ['fp-detail', { title: 'No button', onback: true }]);
    expect(detailWithBack(s.tree.root)).toBe(null);
    // Where it may not stand it is not drawn, and takes no Escape.
    s.show(['fp-grid', { label: 'x' }, [detail('Hidden')]]);
    expect(detailWithBack(s.tree.root)).toBe(null);
  });

  it('is asked once while it stands as it did, and again when it shows something else', () => {
    const s = surface();
    s.show(detail('Season 2'));
    expect(s.back()).toBe(true);
    expect(s.back()).toBe(false);
    // Something in it changed, and not the page.
    const node = s.node('fp-detail');
    s.tree.prop(node.id, 'facts', ['1931']);
    s.way.arrived(s.tree.root);
    expect(s.back()).toBe(false);
    // The same tag with the page before it.
    s.tree.prop(node.id, 'title', 'Series');
    s.way.arrived(s.tree.root);
    expect(s.back()).toBe(true);
    s.tree.prop(node.id, 'title', 'Season 2');
    s.way.arrived(s.tree.root);
    s.tree.prop(node.id, 'title', 'Series');
    s.way.arrived(s.tree.root);
    expect(s.back()).toBe(true);
  });
});

describe('the card the viewer comes back to', () => {
  it('is looked for once the detail page is gone, whenever its list comes', () => {
    const s = surface();
    s.show(grid('All', 'a', 'b', 'c'));
    s.press('b', 1);
    expect(s.show(detail('B'))).toBe(null);
    s.back();
    expect(s.way.arrived(s.tree.root)).toBe(null);
    expect(s.show(['fp-spinner', {}])).toBe(null);
    expect(s.show(grid('All', 'a', 'b', 'c'))).toMatchObject({ id: 'b', index: 1, place: PLACE, list: { tag: 'fp-grid' } });
    expect(s.way.due).toBe(false);
  });

  it('is not looked for when the page was left in another way, or the viewer took the page in hand', () => {
    const s = surface();
    s.show(grid('All', 'a'));
    s.press('a');
    s.show(detail('A'));
    expect(s.show(grid('All', 'a'))).toBe(null);
    s.press('a');
    s.show(detail('A'));
    s.back();
    s.way.handled();
    expect(s.show(grid('All', 'a'))).toBe(null);
  });

  it('goes back through several pages, each to its own card', () => {
    const s = surface();
    const home = grid('All', 'a', 'b');
    const a = detail('A', shelf('Similar', 'b', 'd'));
    const d = detail('D', shelf('Similar', 'a', 'e'));
    s.show(home);
    s.press('a');
    s.show(a);
    s.press('d', 1);
    s.show(d);
    // A film of this page played from its card, which led nowhere.
    s.press('e', 1);
    s.back();
    expect(s.show(a)).toMatchObject({ id: 'd' });
    s.back();
    expect(s.show(home)).toMatchObject({ id: 'a', list: { tag: 'fp-grid' } });
  });

  it('goes back through several pages drawn with one tag', () => {
    const s = surface();
    s.show(grid('All', 'a'));
    s.press('a');
    s.show(detail('A', shelf('Similar', 'd')));
    const node = s.node('fp-detail');
    s.press('d');
    s.tree.prop(node.id, 'title', 'D');
    s.way.arrived(s.tree.root);
    s.back();
    s.tree.prop(node.id, 'title', 'A');
    expect(s.way.arrived(s.tree.root)).toMatchObject({ id: 'd' });
    s.back();
    expect(s.show(grid('All', 'a'))).toMatchObject({ id: 'a' });
  });

  it('is in the list it was pressed in, when another has it too', () => {
    const s = surface();
    const home = [shelf('Continue', 'a', 'b'), shelf('Films', 'a', 'b')];
    s.show(...home);
    s.way.opened(s.tree.root.last!.first!, 0, PLACE);
    s.show(detail('A'));
    s.back();
    expect(s.show(...home)?.list.held('title')).toBe('Films');
  });

  it('is found in a list of another name only when no other has it', () => {
    const s = surface();
    const again = (...then: Part[]) => {
      s.show(grid('12 films', 'a'));
      s.press('a');
      s.show(detail('A'));
      s.back();
      return s.show(...then);
    };
    expect(again(grid('11 films', 'a'))).toMatchObject({ id: 'a' });
    expect(again(grid('11 films', 'a'), grid('Mine', 'a'))).toBe(null);
    expect(again(shelf('11 films', 'a'))).toBe(null);
  });

  it('is waited for while its list is empty, in the one drawn in its place too', () => {
    const s = surface();
    s.show(grid('All', 'a', 'b'));
    s.press('b', 1);
    s.show(detail('B'));
    s.back();
    expect(s.show(grid('All'))).toBe(null);
    expect(s.way.due).toBe(true);
    const back = s.show(grid('All', 'a', 'b'));
    expect(back).toMatchObject({ id: 'b' });
    expect(back?.list).toBe(s.node('fp-grid'));
  });

  it('is nobody’s when two lists of one name have it', () => {
    const s = surface();
    const home = [shelf('New', 'a'), shelf('New', 'a')];
    s.show(...home);
    s.press('a');
    s.show(detail('A'));
    s.back();
    expect(s.show(...home)).toBe(null);
    expect(s.way.due).toBe(false);
  });

  it('that is gone leaves its list, for the place it was scrolled to', () => {
    const s = surface();
    s.show(grid('All', 'a', 'b'));
    s.press('a');
    s.show(detail('A'));
    s.back();
    const back = s.show(grid('All', 'b'))!;
    expect(back.list).toBe(s.node('fp-grid'));
    expect(cardWith(back.list.kids.map((k) => k.held('id')), back.id, back.index)).toBe(-1);
  });

  it('is nobody’s without an identity, nor after something else was done on its page', () => {
    const s = surface();
    s.show(grid('All', 'a', null));
    s.press('a');
    // It played; then a card with no identity opened a page.
    s.way.opened(s.node('fp-card', (n) => n.held('id') === undefined), 1, PLACE);
    s.show(detail('X'));
    s.back();
    expect(s.show(grid('All', 'a', null))).toBe(null);
    expect(s.way.due).toBe(false);

    s.press('a');
    s.add(['fp-button', {}]);
    s.way.acted(s.node('fp-button'));
    s.show(detail('Any film'));
    s.back();
    expect(s.show(grid('All', 'a'))).toBe(null);
  });
});

it('of two cards with one identity the nearer to where it was is taken', () => {
  expect(cardWith(['a', 'b', 'a', undefined, 'a'], 'a', 3)).toBe(2);
  expect(cardWith(['a', 'b', 'a'], 'a', 0)).toBe(0);
  expect(cardWith(['b', undefined], 'a', 0)).toBe(-1);
});

it('another title’s page is told from the same one drawn anew or given its full title', () => {
  const s = surface();
  s.show(grid('All', 'a'));
  expect(detailIn(s.tree.root)).toBe(null);
  s.show(['fp-detail', { title: 'Series' }, [detail('Episode')]]);
  const at = detailIn(s.tree.root);
  expect(at?.title).toBe('Episode');

  const page = (id: number, title: string) => ({ id, title });
  expect(turnedTo(page(1, 'River'), null, true)).toBe(false);
  expect(turnedTo(null, page(1, 'River'), false)).toBe(true);
  expect(turnedTo(page(1, 'River'), page(2, 'Lake'), false)).toBe(true);
  expect(turnedTo(page(1, 'River'), page(1, 'Lake'), true)).toBe(true);
  expect(turnedTo(page(1, 'River'), page(1, 'River (1951)'), false)).toBe(false);
  expect(turnedTo(page(1, 'River'), page(1, 'River'), true)).toBe(false);
  expect(turnedTo(page(1, 'River'), page(2, 'River'), false)).toBe(false);
});
