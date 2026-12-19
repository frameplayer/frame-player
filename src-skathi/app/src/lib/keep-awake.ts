/// One hold on the display, following what is wanted of it. The answer to a request comes later, so each
/// step looks at what is wanted now: a film paused before the hold arrived gives it straight back.
import type { AwakeHold } from '$host/awake';

type Ask = (onGone: () => void) => Promise<AwakeHold>;

export class AwakeKeeper {
  #wanted = false;
  #held: AwakeHold | null = null;
  #asking = false;
  /// Wanted anew while a request was out: its refusal answered what was wanted before.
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
        // Taken away (the window minimized): asked for again when it is wanted again, which is when it is back.
        this.#held = null;
      });
      this.#held = hold;
    } catch (e) {
      // Not asked again until something changes: a system that refuses would be asked in a loop.
      console.warn('the display is not kept on:', e);
    } finally {
      this.#asking = false;
    }
    if (!this.#wanted) this.#let();
    else if (this.#anew) void this.#take();
  }
}
