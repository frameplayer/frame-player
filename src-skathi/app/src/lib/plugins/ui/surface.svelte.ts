/**
 * One place on the page a plugin draws in: its batches in, its events out, and the end of it when the
 * stream is not what it should be.
 */
import { flushSync, untrack } from 'svelte';
import { UiTree, type Dropped, type UiNode } from './tree.svelte';
import { readBatch, WireError, type WireFault } from './wire';
import { needsWidth } from './width';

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
  /** What is drawn came to need the catalog's width, or no longer does (`needsWidth`). */
  onwidth?: (wide: boolean) => void;
}

/** What may wait to be drawn: more arrives only from a plugin that writes faster than a page can show. */
const QUEUE = { batches: 256, bytes: 16 * 1024 * 1024 };
/** A batch that took this long to draw is followed by a pause twice as long, so the page has most of its time. */
const LONG_MS = 4;

export class Surface {
  readonly id: number;
  readonly plugin: { id: string; name: string };
  readonly tree: UiTree;
  stopped = $state.raw<{ fault: WireFault; detail: string } | null>(null);
  /** The element everything is drawn in, for the keyboard's place (`#keepFocus`). */
  host = $state.raw<HTMLElement | undefined>();

  /**
   * Moves on when what is drawn stands elsewhere and no size says so: its element was lent to another
   * box, or the plugin put two parts in another order. What follows the view is measured anew (`watchView`).
   */
  place = $state.raw(0);

  #seq = 0;
  #queue: ArrayBuffer[] = [];
  #queued = 0;
  #resumeAt = 0;
  #waiting = 0;
  #ended = false;
  #wide: boolean | null = null;
  readonly #options: SurfaceOptions;

  constructor(id: number, options: SurfaceOptions) {
    this.id = id;
    this.plugin = options.plugin;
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
    const wide = needsWidth(this.tree.root);
    if (wide !== this.#wide) {
      this.#wide = wide;
      this.#options.onwidth?.(wide);
    }
    const took = performance.now() - started;
    if (took > LONG_MS) this.#resumeAt = performance.now() + took * 2;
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
    this.#options.post({ t: 'ev', s: this.id, n: node.id, e: event, v: fields, ...(revision === undefined ? {} : { r: revision }) });
    return true;
  }

  /** Something happened to a node. The texts and switches that wait go first: the plugin answers by what it knows. */
  fire(node: UiNode, event: string, fields: Record<string, unknown> = {}): boolean {
    this.tree.flushOwned();
    return this.#post(node, event, fields);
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

  end(): void {
    this.#ended = true;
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
