/**
 * A value the page sets and mpv reports back, held against its own echoes: mpv's reports come
 * later, in batches, up to 9 units behind a fast drag of the volume (KNOWN-ISSUES 98).
 *
 * The mirror takes the value at once (`sent`), and reports are believed (`accept`) again once mpv
 * has reported the value last sent. A report that never comes (a queue overflow, mpv holding the
 * value to its own limit) ends the hold after `holdMs`.
 */
export class Setpoint {
  private value: number | null = null;
  private at = 0;

  constructor(private readonly holdMs = 1000) {}

  /** The page has just written `value`. */
  sent(value: number, now: number): void {
    this.value = value;
    this.at = now;
  }

  /** Whether a report of `value` (from mpv's events or a read) may go into the mirror. */
  accept(value: number, now: number): boolean {
    if (this.value === null) return true;
    if (Math.abs(value - this.value) < 1e-6 || now - this.at > this.holdMs) {
      this.value = null;
      return true;
    }
    return false;
  }

  /** Something else is changing the value (a toggle, a script): every report counts again. */
  forget(): void {
    this.value = null;
  }
}
