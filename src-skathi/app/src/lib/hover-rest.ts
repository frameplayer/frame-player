/**
 * When the seek preview opens under a hovering pointer: only once the hover has lasted `delay` ms,
 * so a pointer on its way across the seekbar opens nothing. Once open, moving along the bar keeps
 * it open, and a return within `grace` ms opens it again at once. A press is never delayed.
 *
 * The popup, the storyboard request and the end screen's cards wait for it; the bar's own time
 * readout does not. The pure part of the gate `seekbar.svelte.ts` keeps.
 */

/**
 * The hover counts as one a viewer means: it has rested, or the bar is pressed. It opens the
 * preview, and makes the end screen's cards step aside.
 */
export function hoverEngaged(hovering: boolean, rested: boolean, pressed: boolean): boolean {
  return hovering && (rested || pressed);
}

export class HoverRest {
  /// The popup may be drawn.
  open = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /// When an open gate last closed, for the grace. A pass that never opened it leaves this alone.
  private closedAt = -Infinity;

  constructor(
    private readonly delay: number,
    private readonly grace: number,
    /// Called on every change of `open`, and only then.
    private readonly onChange: (open: boolean) => void,
  ) {}

  /// `hovering` while the bar has a hover time, `pressed` while it is held. Called as often as the
  /// hover moves.
  set(hovering: boolean, pressed = false) {
    if (!hovering) {
      this.cancel();
      if (this.open) {
        this.closedAt = Date.now();
        this.flip(false);
      }
      return;
    }
    if (this.open) return;
    if (pressed || Date.now() - this.closedAt <= this.grace) {
      this.cancel();
      this.flip(true);
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flip(true);
    }, this.delay);
  }

  /// Back to the start, with no grace: the bar left the page.
  reset() {
    this.cancel();
    this.closedAt = -Infinity;
    if (this.open) this.flip(false);
  }

  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private flip(open: boolean) {
    this.open = open;
    this.onChange(open);
  }
}
