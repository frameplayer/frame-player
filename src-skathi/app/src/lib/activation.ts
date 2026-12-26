/**
 * The click that brings the window forward is not a command. Letting it through pauses the film
 * every time the viewer comes back to the player; swallowing too much reads as a click that did
 * nothing. Why the order of the click and the activation cannot be relied on is with the caller in
 * `input.svelte.ts`.
 */
export class ActivationGate {
  private activatedAt = -Infinity;

  /** `enabled` is the platform: only macOS withholds the activating click. */
  constructor(private readonly enabled: boolean) {}

  /** The `focus` event, however it was caused. */
  activated(now: number): void {
    this.activatedAt = now;
  }

  /**
   * Whether a click at `now` is the one that activated the window, or its partner in a double click
   * on it. `hasFocus` is `document.hasFocus()` at the click: false is the activating click arriving
   * before the page knows it is focused. `interval` is the system's double-click interval.
   */
  swallows(now: number, hasFocus: boolean, interval: number): boolean {
    if (!this.enabled) return false;
    if (!hasFocus) this.activatedAt = now;
    return now - this.activatedAt < interval;
  }
}
