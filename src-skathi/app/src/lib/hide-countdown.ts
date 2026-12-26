/**
 * The countdown that hides the bars after the pointer rests, counted from when they are on screen:
 * a poke while they are held away (`chrome.unsteady`, `chrome.warming`) waits for the hold's end,
 * and the countdown begins after the bars' first frame, so a frame drawn late is not taken out of
 * the time they stand.
 *
 * Pure: `chrome.svelte.ts` gives it the timers and the frames, and says when a hold begins and
 * ends.
 */

export interface CountdownClock {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /// `fn` once the next frame has been drawn.
  afterFrame(fn: () => void): void;
}

/// Frames waited after the bars are let up: the one that applies the change, and the one after it,
/// which is not drawn before the first is done.
const SHOWN_AFTER_FRAMES = 2;

export class HideCountdown {
  private timer: unknown;
  /// Bumped by anything that cancels: a frame wait that comes back after it does nothing.
  private run = 0;
  /// Between letting the bars up and their first frame drawn.
  private waiting = false;
  private ms = 0;
  /// A poke came during a hold, and the countdown is owed when the hold ends.
  pending = false;

  constructor(
    private readonly clock: CountdownClock,
    private readonly hide: () => void,
  ) {}

  /**
   * The bars are to stand `ms` from now. `held`: they are kept away for now. `up`: already on
   * screen, so the time counts from here.
   */
  poke(ms: number, s: { held: boolean; up: boolean }) {
    this.cancel();
    this.ms = ms;
    if (s.held) this.pending = true;
    else this.arm(!s.up);
  }

  /// A hold began: a countdown under way is owed again.
  hold() {
    if (this.timer === undefined && !this.waiting) return;
    this.cancel();
    this.pending = true;
  }

  release() {
    if (!this.pending) return;
    this.cancel();
    this.arm(true);
  }

  /// The bars were sent away by something else (a fullscreen change, the mini player).
  stop() {
    this.cancel();
  }

  private cancel() {
    this.run += 1;
    this.waiting = false;
    this.pending = false;
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
  }

  private arm(afterShown: boolean) {
    const run = this.run;
    const start = () => {
      if (run !== this.run) return;
      this.waiting = false;
      this.timer = this.clock.setTimer(() => {
        if (run !== this.run) return;
        this.timer = undefined;
        this.hide();
      }, this.ms);
    };
    if (!afterShown) return start();
    this.waiting = true;
    let left = SHOWN_AFTER_FRAMES;
    const frame = () => {
      if (run !== this.run) return;
      if (--left <= 0) start();
      else this.clock.afterFrame(frame);
    };
    this.clock.afterFrame(frame);
  }
}

/// How long after a file's arrival, or after the hold that kept its bars away, a wake does not
/// raise them, ms: the window's focus at a launch or a hand-off reaches the page a few hundred ms
/// either side of the file's `filename`.
export const OPEN_QUIET_MS = 1000;

/**
 * A file being opened owns the bars until it is on screen (the setting "show the controls when a
 * file opens", `windowPrefs.barOnOpen`).
 *
 * An open by one of the verbs (`loadFiles`) begins it, and the file's arrival says whether the bars
 * come up. Until `OPEN_QUIET_MS` after that, or after the hold that follows, a wake (the window's
 * focus, the page made visible) is the system's activation, not the viewer; a move of the pointer
 * or a key ends the quiet at once. A file the queue moves on to is no open.
 *
 * Pure: `chrome.svelte.ts` gives it the timers and tells it the steps.
 */
export class OpenQuiet {
  private timer: unknown;
  /// `opening` until the file arrives, `arrived` until the quiet runs out.
  private phase: 'none' | 'opening' | 'arrived' = 'none';
  /// The bars are owed a show at the arrival.
  private show = false;

  constructor(
    private readonly clock: Pick<CountdownClock, 'setTimer' | 'clearTimer'>,
    private readonly graceMs = OPEN_QUIET_MS,
  ) {}

  /// An open began; `show` is the viewer's setting.
  opening(show: boolean) {
    this.clear();
    this.phase = 'opening';
    this.show = show;
  }

  /// The file is there. `show`: raise the bars for it now (they wait for any hold themselves).
  /// `quiet`: an open is behind it and the setting is off, so bars that only a wake raised go.
  /// `null`: the queue moved on, nothing changes.
  arrived(held: boolean): 'show' | 'quiet' | null {
    const show = this.show;
    this.show = false;
    if (this.phase === 'none') return show ? 'show' : null;
    const opened = this.phase === 'opening';
    this.phase = 'arrived';
    if (held) this.clear();
    else this.runOut();
    return show ? 'show' : opened ? 'quiet' : null;
  }

  hold() {
    if (this.phase === 'arrived') this.clear();
  }

  release() {
    if (this.phase === 'arrived') this.runOut();
  }

  /// The viewer moved the pointer or pressed a key: wakes count again. A show owed is still owed.
  input() {
    this.clear();
    this.phase = 'none';
  }

  failed() {
    this.input();
    this.show = false;
  }

  get quiet(): boolean {
    return this.phase !== 'none';
  }

  private clear() {
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
  }

  private runOut() {
    this.clear();
    this.timer = this.clock.setTimer(() => {
      this.timer = undefined;
      this.phase = 'none';
    }, this.graceMs);
  }
}
