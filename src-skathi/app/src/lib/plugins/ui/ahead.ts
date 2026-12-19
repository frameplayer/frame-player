/**
 * The pictures of the pages that cards open, fetched ahead (`fp-card` `prefetch`): one queue for every card of
 * every plugin, so that what is fetched for a page nobody may open never stands in the way of what is on screen.
 *
 * - A card wants its pictures while it is in sight (`want`), and no more when it leaves it, leaves the page or its
 *   list changes (the function `want` returns): what it wanted that was not begun is dropped.
 * - What was begun goes on to its end in one place for all cards (`AheadPictures.svelte`), whatever became of the
 *   card: the gate would finish a request whose element went anyway, holding one of its permits, so stopping it
 *   here would only let more than `AT_ONCE` run at once. What it brings the gate keeps.
 * - `AT_ONCE` at a time, and only while no picture on screen is waited for (`busy`) and has not been for `QUIET` ms.
 * - Nothing is remembered once a picture has loaded or failed (`done`): the picture gate answers for what it keeps,
 *   and forgets it when it must.
 */

export const AT_ONCE = 2;
export const QUIET = 300;

/** A timer: `run` after `ms`; the function returned cancels it. */
export type After = (ms: number, run: () => void) => () => void;

export class Ahead {
  /** What each card wants, in its order, each address once. */
  readonly #wants = new Map<object, readonly string[]>();
  /** Wanted and not begun, in the order they were first wanted. */
  #waiting: string[] = [];
  /** Under way, in `AheadPictures.svelte`, until each has loaded or failed. */
  readonly running = new Set<string>();
  /** Pictures on screen still loading. */
  #busy = 0;
  /** `QUIET` has passed since the last of them loaded. */
  #quiet = false;
  #timer: (() => void) | null = null;

  constructor(
    private readonly after: After,
    /** `running` changed: the cards draw what they fetch from it. */
    private readonly changed: () => void,
  ) {}

  /** A card in sight wants these, in this order. The same list again changes nothing. */
  want(card: object, addresses: readonly string[]): () => void {
    const list = [...new Set(addresses)];
    const before = this.#wants.get(card);
    // A card that has just come into sight has its own picture to load first, which may not have begun yet:
    // the screen counts as changed, and the quiet starts again.
    if (!before) {
      this.#quiet = false;
      this.#timer?.();
      this.#timer = null;
    }
    if (!before || before.join('\n') !== list.join('\n')) {
      this.#wants.set(card, list);
      for (const address of list) if (!this.#waiting.includes(address) && !this.running.has(address)) this.#waiting.push(address);
      this.#forgetUnwanted();
    }
    this.#arm();
    this.#pump();
    return () => this.#leave(card);
  }

  /** A picture on screen began (`1`) or ended (`-1`) loading. */
  busy(by: 1 | -1): void {
    this.#busy = Math.max(0, this.#busy + by);
    if (this.#busy > 0) {
      this.#quiet = false;
      this.#timer?.();
      this.#timer = null;
    } else this.#arm();
  }

  /** A picture fetched ahead loaded or failed: its element goes, and nothing is kept of it here. Said once for each:
   *  its element is the only one of that address. */
  done(address: string): void {
    if (!this.running.delete(address)) return;
    this.changed();
    this.#pump();
  }

  /** What was under way went with the page that drew it: nothing is waited for from it. */
  stop(): void {
    if (!this.running.size) return;
    this.running.clear();
    this.changed();
    this.#pump();
  }

  /** What is wanted and not begun, in its order. */
  get waiting(): readonly string[] {
    return this.#waiting;
  }

  #leave(card: object): void {
    if (!this.#wants.delete(card)) return;
    this.#forgetUnwanted();
  }

  #wanted(address: string): boolean {
    for (const list of this.#wants.values()) if (list.includes(address)) return true;
    return false;
  }

  #forgetUnwanted(): void {
    this.#waiting = this.#waiting.filter((address) => this.#wanted(address));
  }

  #arm(): void {
    if (this.#busy > 0 || this.#quiet || this.#timer || !this.#waiting.length) return;
    this.#timer = this.after(QUIET, () => {
      this.#timer = null;
      this.#quiet = true;
      this.#pump();
    });
  }

  #pump(): void {
    if (!this.#quiet || this.#busy > 0) return;
    let begun = false;
    while (this.running.size < AT_ONCE && this.#waiting.length) {
      this.running.add(this.#waiting.shift() as string);
      begun = true;
    }
    if (begun) this.changed();
  }
}
