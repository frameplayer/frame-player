// What happens to the page's calls into mpv while there is no mpv yet: it is created on the first open, since
// an idle core costs a few hundred wakeups a second on the start screen. Pure.
//
// - a property written (`setProperty`, or the `set` command) is held, the last value per name, and written
// right after mpv is initialized;
// - an open (`loadfile`, `loadlist`) creates mpv first;
// - any other command resolves without effect. A toggle is a command (`cycle`), so it is dropped, never
// replayed onto a state it was not computed against;
// - a read is refused by `mpv.ts`, as the host refuses one before `init`.

export class MpvGate {
  up = false;
  /** In the order each name was first written. */
  #held = new Map<string, () => void>();
  #create: (() => Promise<unknown>) | null = null;

  /** The page's `startPlayer`. */
  creator(create: () => Promise<unknown>): void {
    this.#create = create;
  }

  hold(name: string, write: () => void): void {
    // A later write keeps the name's place.
    this.#held.set(name, write);
  }

  /** For the tests and the diagnostics. */
  get pending(): number {
    return this.#held.size;
  }

  /** Resolves even when creation failed. */
  async create(): Promise<void> {
    if (this.up || !this.#create) return;
    await this.#create().catch(() => {});
  }

  /**
   * mpv was just initialized: what was held is written now, before anything else is sent. A host call runs
   * its native side before it returns (`calls.ts`), so no write the page makes meanwhile can land in the
   * middle.
   */
  opened(): void {
    this.up = true;
    const held = [...this.#held.values()];
    this.#held.clear();
    for (const write of held) write();
  }

  closed(): void {
    this.up = false;
  }
}
