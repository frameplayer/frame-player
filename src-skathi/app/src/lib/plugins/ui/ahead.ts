/**
 * The pictures of the pages that cards open, fetched ahead (`fp-card` `prefetch`): one queue for every card of
 * every plugin, so that what is fetched for a page nobody may open never stands in the way of what is on screen.
 *
 * - A card wants its pictures while it is in sight (`want`), and no more when it leaves it, leaves the page or its
 *   list changes (the function `want` returns): what it wanted that was not begun is dropped.
 * - What was begun goes on to its end, whatever became of the card or of the plugin's page: the gate would finish
 *   a request nobody waits for anyway, holding one of its permits, so letting go of it here would only let more
 *   than `AT_ONCE` run at once. What it brings the gate keeps.
 * - `AT_ONCE` at a time, and only while no picture on screen is waited for (`busy`) and has not been for `QUIET` ms.
 * - Nothing is remembered once a picture has loaded or failed: the picture gate answers for what it keeps,
 *   and forgets it when it must.
 */

export const AT_ONCE = 2;
export const QUIET = 300;
/** A picture that has said nothing in this long is given up, so that a lost end does not stop the queue for good. */
export const LOST = 60_000;

/** A timer: `run` after `ms`; the function returned cancels it. */
export type After = (ms: number, run: () => void) => () => void;

export class Ahead {
  /** What each card wants, in its order, each address once. */
  readonly #wants = new Map<object, readonly string[]>();
  /** Wanted and not begun, in the order they were first wanted. */
  #waiting: string[] = [];
  /** Under way, until each has loaded or failed. */
  readonly running = new Set<string>();
  /** Pictures on screen still loading. */
  #busy = 0;
  /** `QUIET` has passed since the last of them loaded. */
  #quiet = false;
  #timer: (() => void) | null = null;

  constructor(
    private readonly after: After,
    /** Fetches a picture, and calls `end` once it has loaded or failed, never before it returns. The function
     *  returned lets go of what held it, called at its end and when it is given up. */
    private readonly fetch: (address: string, end: () => void) => () => void,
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
    while (this.running.size < AT_ONCE && this.#waiting.length) this.#begin(this.#waiting.shift() as string);
  }

  /** Its end is taken once: one that comes after it was given up says nothing of a later fetch of the address. */
  #begin(address: string): void {
    this.running.add(address);
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      lost();
      letGo();
      this.running.delete(address);
      this.#pump();
    };
    const lost = this.after(LOST, end);
    const letGo = this.fetch(address, end);
  }
}
