/**
 * One place on the page a plugin draws in: its batches in, its events out, and the end of it when the
 * stream is not what it should be.
 */
import { flushSync, untrack } from 'svelte';
import { menuOf } from './card-menu';
import { atNextHand } from './scroller';
import { UiTree, type Dropped, type UiNode } from './tree.svelte';
import { readBatch, WireError, type WireFault } from './wire';
import { detailIn, detailWithBack, turnedTo, WayBack, type Detail, type Place, type Return } from './way-back';
import { shapeOf, startsWithArt, type PageShape } from './width';

/** What the page posts to the isolate. `r` goes with a change of a value the viewer owns (`wire.ts`). */
export interface SurfaceEvent {
  t: 'ev';
  s: number;
  n: number;
  e: string;
  v: Record<string, unknown>;
  r?: number;
}

export interface SurfaceOptions {
  plugin: { id: string; name: string };
  post: (event: SurfaceEvent) => void;
  /** Whether the plugin may show a picture from this address. */
  allowedImage: (url: string) => boolean;
  /** Where the page loads that picture from; without it, from where it is. */
  pictureAt?: (url: string) => string | null;
  /** The surface stopped: its stream was broken or over a limit. Nothing more is drawn or sent. */
  onstop?: (fault: WireFault, detail: string) => void;
  /** The sheet's head around it draws the way back (`PageSeen.back`), so the page does not. */
  headed?: boolean;
  /** What is drawn became another page, or the way back on it changed. */
  onpage?: (page: PageSeen) => void;
  /** Another title's page came in place of what stood: it is read from its top. */
  onturn?: () => void;
}

/** What the sheet around a surface has to know of the page on it. */
export interface PageSeen {
  shape: PageShape;
  /** Another one for another page, as far as it can be told. */
  key: string;
  /** The text of the way back, as `back()` takes it; empty without one. */
  back: string;
  /** It begins with a title's wide picture (`startsWithArt`). */
  art: boolean;
}

/** What may wait to be drawn: more arrives only from a plugin that writes faster than a page can show. */
const QUEUE = { batches: 256, bytes: 16 * 1024 * 1024 };
/** A batch that took this long to draw is followed by a pause twice as long, so the page has most of its time. */
const LONG_MS = 4;
/** The sheet may turn to another width just after a page is drawn: a list come back to is put right for so long. */
const SETTLE_MS = 700;
const TEXT_FIELD = 'input, textarea, [contenteditable="true"]';

export class Surface {
  readonly id: number;
  readonly plugin: { id: string; name: string };
  readonly headed: boolean;
  readonly tree: UiTree;
  stopped = $state.raw<{ fault: WireFault; detail: string } | null>(null);
  /** Kept on screen for the next isolate (`hold`): it shows what it showed, and lifts nothing out of its box. */
  held = $state(false);
  /** The element everything is drawn in, for the keyboard's place (`#keepFocus`). */
  host = $state.raw<HTMLElement | undefined>();

  /**
   * Moves on when what is drawn stands elsewhere and no size says so: its element was lent to another
   * box, or the plugin put two parts in another order. What follows the view is measured anew (`watchView`).
   */
  place = $state.raw(0);

  /** The list the viewer has just come back to, until its card has the keyboard again (`Cards`, `Shelf`). */
  returning = $state.raw<Return | null>(null);
  readonly #way = new WayBack();
  /** What had the keyboard when they went back. */
  #focused: Element | null = null;
  #unwatch: (() => void) | null = null;
  #settling: ReturnType<typeof setTimeout> | undefined;

  #seq = 0;
  #queue: ArrayBuffer[] = [];
  #queued = 0;
  #resumeAt = 0;
  #waiting = 0;
  #ended = false;
  #page: PageSeen | null = null;
  #detail: Detail | null = null;
  /** The viewer did something since the last page came. */
  #touched = false;
  readonly #options: SurfaceOptions;

  constructor(id: number, options: SurfaceOptions) {
    this.id = id;
    this.plugin = options.plugin;
    this.headed = options.headed === true;
    this.#options = options;
    this.tree = new UiTree(options.allowedImage, (node, value, revision) => {
      const event = node.tag === 'fp-input' ? 'input' : 'change';
      return this.#post(node, event, { [node.ownedName as string]: value }, revision);
    });
  }

  get dropped(): Dropped {
    return this.tree.dropped;
  }

  /** The address an `<img>` is given for a picture of the plugin's, or null for none. */
  pictureAt(src: unknown): string | null {
    if (typeof src !== 'string' || !src) return null;
    return this.#options.pictureAt ? this.#options.pictureAt(src) : src;
  }

  apply(buffer: unknown): void {
    if (this.#ended) return;
    if (this.#queue.length === 0 && performance.now() >= this.#resumeAt) return this.#draw(buffer);
    // Checked where it is read; here only its weight matters.
    const bytes = buffer instanceof ArrayBuffer ? buffer.byteLength : 0;
    if (this.#queue.length >= QUEUE.batches || this.#queued + bytes > QUEUE.bytes) {
      return this.stop('flood', `${this.#queue.length} batches wait`);
    }
    this.#queue.push(buffer as ArrayBuffer);
    this.#queued += bytes;
    this.#later();
  }

  #later(): void {
    if (this.#waiting || this.#ended) return;
    this.#waiting = requestAnimationFrame(() => {
      this.#waiting = 0;
      // Many short batches are as long as one long one: the rest waits for the next frame, and input goes first.
      const began = performance.now();
      while (this.#queue.length && !this.#ended && performance.now() >= this.#resumeAt) {
        const next = this.#queue.shift() as ArrayBuffer;
        this.#queued -= next instanceof ArrayBuffer ? next.byteLength : 0;
        this.#draw(next);
        if (performance.now() - began > LONG_MS) break;
      }
      if (this.#queue.length) this.#later();
    });
  }

  #draw(buffer: unknown): void {
    const started = performance.now();
    try {
      readBatch(buffer, ++this.#seq, this.tree);
    } catch (error) {
      if (!(error instanceof WireError)) throw error;
      return this.stop(error.fault, error.message);
    }
    this.#keepFocus(() => this.tree.commit());
    if (this.tree.takeReordered()) this.moved();
    const { due } = this.#way;
    const back = this.#way.arrived(this.tree.root);
    if (back) this.returning = back;
    else if (due && !this.#way.due) this.#forgetReturn();
    this.#tellPage();
    const took = performance.now() - started;
    if (took > LONG_MS) this.#resumeAt = performance.now() + took * 2;
  }

  #tellPage(): void {
    const { root } = this.tree;
    const detail = detailIn(root);
    const back = detailWithBack(root)?.held('back');
    const key = `${root.kids.map((kid) => kid.id).join(' ')}/${detail ? `${detail.id} ${String(detail.title)}` : ''}`;
    const page: PageSeen = { shape: shapeOf(root), key, back: typeof back === 'string' ? back : '', art: startsWithArt(root) };
    const was = this.#page;
    if (!was || was.shape !== page.shape || was.key !== page.key || was.back !== page.back || was.art !== page.art) this.#options.onpage?.((this.#page = page));
    const turned = turnedTo(this.#detail, detail, this.#touched);
    // A spinner, or a word beside it, between two drawings of one page is not another page: the title's page before it
    // is still the last.
    if (detail || (page.shape !== 'empty' && page.shape !== 'words')) this.#detail = detail;
    if (!turned) return;
    this.#touched = false;
    this.#options.onturn?.();
  }

  moved(): void {
    this.place = untrack(() => this.place) + 1;
  }

  /**
   * The element with the keyboard is moved by a reorder, and an element that is moved loses it. Given
   * back only when nobody has it: a field the batch drew with `autofocus` has taken it on purpose.
   */
  #keepFocus(change: () => void): void {
    const had = this.host?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const field = had?.tagName === 'INPUT' ? { from: (had as HTMLInputElement).selectionStart, to: (had as HTMLInputElement).selectionEnd } : null;
    change();
    flushSync();
    const now = document.activeElement;
    if (!had || (now && now !== document.body && now !== document.documentElement) || !this.host?.contains(had)) return;
    had.focus({ preventScroll: true });
    if (field && field.from !== null) (had as HTMLInputElement).setSelectionRange(field.from, field.to);
  }

  #post(node: UiNode, event: string, fields: Record<string, unknown>, revision?: number): boolean {
    if (this.#ended || !node.live || !node.listens.has(event)) return false;
    if (event !== 'end') this.#touched = true;
    // A list's own word that its end is near is nobody's doing, and a card's press is `open`'s: its play button is not.
    if (event !== 'end' && !(node.tag === 'fp-card' && event === 'press')) this.#acted(node, event);
    this.#options.post({ t: 'ev', s: this.id, n: node.id, e: event, v: fields, ...(revision === undefined ? {} : { r: revision }) });
    return true;
  }

  /** Something happened to a node. The texts and switches that wait go first: the plugin answers by what it knows. */
  fire(node: UiNode, event: string, fields: Record<string, unknown> = {}): boolean {
    this.tree.flushOwned();
    return this.#post(node, event, fields);
  }

  /** A card was pressed: it may lead to a page the viewer comes back from. */
  open(card: UiNode, index: number, place: Place): boolean {
    this.#forgetReturn();
    // First: a text that waits is the viewer's doing before this press.
    this.tree.flushOwned();
    this.#way.opened(card, index, place);
    return this.fire(card, 'press');
  }

  /** An item of a card's own menu was chosen: sent while the card still offers it, as the viewer's press (`PRESSES`). */
  menu(card: UiNode, id: string): boolean {
    return menuOf(card).some((item) => item.id === id) && this.fire(card, 'menu', { id });
  }

  /**
   * Escape, or the button in the sheet's head (`pressed`): the way back of the innermost detail page. False when
   * there is none, or when that page was sent `back` already and stands there as it did: the plugin did not react,
   * and the next Escape is the player's own again. The button has nothing else to do, and sends every press.
   */
  back(pressed = false): boolean {
    const detail = this.#ended ? null : detailWithBack(this.tree.root);
    return !!detail && (pressed || !this.#way.asked(detail)) && this.fire(detail, 'back');
  }

  #acted(node: UiNode, event: string): void {
    this.#forgetReturn();
    if (event !== 'back') return this.#way.acted(node);
    this.#way.left(node);
    if (!this.#way.due) return;
    this.#focused = document.activeElement;
    this.#unwatch = atNextHand(() => this.#forgetReturn());
  }

  /** The viewer is not taken anywhere any more: they are there, or did something of their own. */
  #forgetReturn(): void {
    this.#way.handled();
    this.#unwatch?.();
    this.#unwatch = this.#focused = null;
    clearTimeout(this.#settling);
    this.#settling = undefined;
    this.returning = null;
  }

  /** The card come back to is on screen, where it was. */
  cameBack(): void {
    this.#settling ??= setTimeout(() => this.#forgetReturn(), SETTLE_MS);
  }

  /**
   * Gives the keyboard to the card come back to, unless the viewer, or a field the plugin drew with
   * `autofocus`, has it elsewhere: what had it when they went back may lose it, a text field never.
   */
  takeFocus(card: HTMLElement | null): boolean {
    const now = document.activeElement;
    if (!card || now === card) return !!card;
    const nowhere = !now || now === document.body || now === document.documentElement || !now.isConnected;
    if (!nowhere && (now !== this.#focused || now.matches(TEXT_FIELD))) return false;
    card.focus({ preventScroll: true });
    return document.activeElement === card;
  }

  /** Enter in a field, or a button that sends: the form around it, if there is one. */
  submit(from: UiNode): boolean {
    let form: UiNode | null = from;
    while (form && form.tag !== 'fp-form') form = form.parent;
    if (!form) return false;
    if (form.props.busy !== true) this.fire(form, 'submit', { values: valuesIn(form) });
    return true;
  }

  stop(fault: WireFault, detail: string): void {
    if (this.#ended) return;
    this.end();
    this.stopped = { fault, detail };
    this.#options.onstop?.(fault, detail);
  }

  /** The last isolate's drawing, kept while the next one draws: nothing more comes or goes. */
  hold(): void {
    this.end();
    this.held = true;
    // The keyboard leaves it; `SurfaceView` keeps it out, and a lifted menu or list closes by `held`.
    const active = this.host?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && this.host?.contains(active)) active.blur();
  }

  end(): void {
    this.#ended = true;
    this.#forgetReturn();
    this.#queue = [];
    this.#queued = 0;
    if (this.#waiting) cancelAnimationFrame(this.#waiting);
    this.#waiting = 0;
  }
}

/** Every named field inside a form, as the viewer left it. */
export function valuesIn(form: UiNode): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = Object.create(null);
  const walk = (node: UiNode) => {
    for (let kid = node.first; kid; kid = kid.next) {
      const { name } = kid.props;
      if (kid.drawn && kid.owned && typeof name === 'string' && name) values[name] = kid.owned.value;
      walk(kid);
    }
  };
  walk(form);
  // A plain object crosses to the isolate; one without a prototype is the same to a clone.
  return values;
}
