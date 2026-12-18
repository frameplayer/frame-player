/**
 * The viewer's way through a plugin's pages, as the player can see it: which detail page Escape goes back from,
 * and which card they came from. A plugin only redraws its surface; that it went back is known by the `back` it
 * was sent and the detail page that then went, and where to return to by the identity (`id`) its author gave the
 * card that was pressed.
 *
 * Reads the tree and nothing of the page's elements: where a card stood is measured by its caller (`scroller.ts`).
 */
import type { UiNode } from './tree.svelte';

/** Where a pressed card stood, in the box that scrolls the page. */
export interface Place {
  /** The card's own top, and that of the list's first line, from the top of what is in view. */
  top: number;
  list: number;
  /** How far a shelf was scrolled. */
  left: number;
}

/** A card pressed on a page the viewer may come back to. */
interface Step {
  /** The page it was pressed on (`pageOf`). */
  page: string;
  tag: string | null;
  name: unknown;
  /** Without one nothing is returned to; the step still stands for its page. */
  id: string | null;
  index: number;
  place: Place;
}

/** A list that is back on screen, and what to bring back in it. The card may be there later, or be gone. */
export interface Return {
  readonly list: UiNode;
  readonly id: string;
  readonly index: number;
  readonly place: Place;
}

const LISTS: ReadonlySet<string | null> = new Set(['fp-shelf', 'fp-grid', 'fp-list']);
/** Pages deep that are remembered. */
const STEPS = 50;

const nameOf = (list: UiNode): unknown => list.held(list.tag === 'fp-shelf' ? 'title' : 'label');

/** The page a node is on: the detail page around it, or the surface's own. One detail tag may show one title after another. */
function pageOf(node: UiNode | null): string {
  for (let at = node; at; at = at.parent) if (at.tag === 'fp-detail') return `${at.id} ${String(at.held('title'))}`;
  return '';
}

/** What of a detail page says that it is another one, with the tag the same. */
const looks = (detail: UiNode): string => JSON.stringify(['title', 'subtitle', 'image', 'back'].map((name) => detail.held(name) ?? null));

function* drawnIn(root: UiNode): Generator<UiNode> {
  for (let kid = root.first; kid; kid = kid.next) {
    if (!kid.drawn) continue;
    yield kid;
    // What is inside a list is its cards.
    if (!LISTS.has(kid.tag)) yield* drawnIn(kid);
  }
}

/** The innermost detail page `fits` says yes to; of two as deep, the later. */
function innermost(root: UiNode, fits: (detail: UiNode) => boolean): UiNode | null {
  let found: UiNode | null = null;
  for (const node of drawnIn(root)) {
    if (node.tag === 'fp-detail' && fits(node) && (!found || node.depth >= found.depth)) found = node;
  }
  return found;
}

/** The innermost detail page that offers a way back and hears it. */
export const detailWithBack = (root: UiNode): UiNode | null => innermost(root, (node) => !!node.held('back') && node.listens.has('back'));

/** The title's page on screen. */
export interface Detail {
  readonly id: number;
  readonly title: unknown;
}

export function detailIn(root: UiNode): Detail | null {
  const node = innermost(root, () => true);
  return node && { id: node.id, title: node.held('title') };
}

/**
 * Whether another title's page stands where `was` (a list, with null) stood: the viewer begins at its top. The
 * same page drawn anew, or given its full title once the answer came, is not another one unless the viewer did
 * something in between (`acted`): one tag may show one title after another.
 */
export function turnedTo(was: Detail | null, now: Detail | null, acted: boolean): boolean {
  if (!now) return false;
  if (!was) return true;
  const retitled = was.title !== now.title;
  return was.id === now.id ? retitled && acted : retitled || acted;
}

/** The place of the card with this identity, the nearest to where it was when there are several; -1 for none. */
export function cardWith(ids: readonly unknown[], id: string, near: number): number {
  let at = -1;
  for (let i = 0; i < ids.length; i++) if (ids[i] === id && (at < 0 || Math.abs(i - near) < Math.abs(at - near))) at = i;
  return at;
}

function holds(list: UiNode, id: string): boolean {
  for (let card = list.first; card; card = card.next) if (card.drawn && card.held('id') === id) return true;
  return false;
}

/**
 * The list of a step among those on screen: the one of the same tag and name that has the card, or had it; by its
 * tag alone (a name with a count in it) only where a single list has the card. `'unclear'` when several of that
 * tag and name have it: an identity is one list's own, so which of them it was cannot be told.
 */
function listOf(lists: readonly UiNode[], step: Step): UiNode | 'unclear' | null {
  const same = lists.filter((list) => list.tag === step.tag);
  const named = same.filter((list) => nameOf(list) === step.name);
  const { id } = step;
  const having = (of: readonly UiNode[]) => (id === null ? [] : of.filter((list) => holds(list, id)));
  const own = having(named);
  if (own.length > 1) return 'unclear';
  if (named.length) return own[0] ?? named[0];
  const others = having(same);
  return others.length === 1 ? others[0] : null;
}

export class WayBack {
  #steps: Step[] = [];
  /** The detail page that was sent `back`, as it looked then. */
  #asked: { detail: UiNode; as: string } | null = null;
  #due = false;

  /** `back` was sent to this page, and it stands there as it did. */
  asked(detail: UiNode): boolean {
    return this.#asked?.detail === detail && this.#asked.as === looks(detail);
  }

  /** The viewer is waiting to be taken back to a card. */
  get due(): boolean {
    return this.#due;
  }

  /** The viewer did something on a page: what was pressed there before is not what they would come back to. */
  acted(node: UiNode): void {
    const page = pageOf(node);
    const from = this.#steps.findIndex((step) => step.page === page);
    if (from >= 0) this.#steps.length = from;
    this.#due = false;
  }

  /** A card was pressed, which may lead to another page. */
  opened(card: UiNode, index: number, place: Place): void {
    const list = card.parent;
    if (!list) return;
    this.acted(card);
    const id = card.held('id');
    if (this.#steps.length >= STEPS) this.#steps.shift();
    this.#steps.push({ page: pageOf(card), tag: list.tag, name: nameOf(list), id: typeof id === 'string' && id ? id : null, index, place });
  }

  /** `back` is sent to a detail page. */
  left(detail: UiNode): void {
    this.acted(detail);
    this.#asked = { detail, as: looks(detail) };
    this.#due = this.#steps.length > 0;
  }

  /** The viewer took the page in hand while it was waited for. */
  handled(): void {
    this.#due = false;
  }

  /** After a batch: the list to bring the viewer back to, once the page they left is gone and a list they came from is there. */
  arrived(root: UiNode): Return | null {
    if (this.#asked && !(this.#asked.detail.live && this.asked(this.#asked.detail))) this.#asked = null;
    if (!this.#due || this.#asked) return null;
    const lists = [...drawnIn(root)].filter((node) => LISTS.has(node.tag));
    // The last one pressed first: a page reached without a card of its own is passed over.
    for (let i = this.#steps.length - 1; lists.length && i >= 0; i--) {
      const step = this.#steps[i];
      const list = listOf(lists, step);
      if (!list) continue;
      // Its cards are still to come, in this list or in one drawn in its place: waited for.
      if (list !== 'unclear' && !list.first) return null;
      this.#steps.length = i;
      this.#due = false;
      return list === 'unclear' || step.id === null ? null : { list, id: step.id, index: step.index, place: step.place };
    }
    return null;
  }
}
