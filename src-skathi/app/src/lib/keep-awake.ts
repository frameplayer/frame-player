/// One hold on the display or on the machine, following what is wanted of it. The answer to a request comes later, so
/// each step looks at what is wanted now.
import type { AwakeHold } from '$host/awake';

type Ask = (onGone: () => void) => Promise<AwakeHold>;

export class AwakeKeeper {
  #wanted = false;
  #held: AwakeHold | null = null;
  #asking = false;
  /// Wanted anew while a request was out.
  #anew = false;

  constructor(private readonly ask: Ask) {}

  want(on: boolean): void {
    this.#wanted = on;
    if (on && this.#asking) this.#anew = true;
    else if (on) void this.#take();
    else this.#let();
  }

  #let(): void {
    this.#held?.release();
    this.#held = null;
  }

  async #take(): Promise<void> {
    if (this.#held) return;
    this.#asking = true;
    this.#anew = false;
    try {
      const hold = await this.ask(() => {
        // Taken away (the window minimized): asked for again when it is back.
        this.#held = null;
      });
      this.#held = hold;
    } catch (e) {
      // Not asked again until something changes: a system that refuses would be asked in a loop.
      console.warn('the system refused to stay awake:', e);
    } finally {
      this.#asking = false;
    }
    if (!this.#wanted) this.#let();
    else if (this.#anew) void this.#take();
  }
}

/// A session paused for longer than this lets the machine sleep: a forgotten one must not hold a
/// laptop awake until its battery is empty.
export const PAUSED_CAST_HOLD_MS = 30 * 60_000;

/// The machine held awake for a session on a television, which reads the film from here.
export class CastHold {
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pausedLong = false;

  constructor(private readonly keeper: AwakeKeeper) {}

  follow(active: boolean, paused: boolean): void {
    if (!active || !paused) {
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = null;
      this.#pausedLong = false;
    } else if (this.#timer === null && !this.#pausedLong) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.#pausedLong = true;
        this.keeper.want(false);
      }, PAUSED_CAST_HOLD_MS);
    }
    this.keeper.want(active && !this.#pausedLong);
  }
}
