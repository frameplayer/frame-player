/**
 * The pointer gone from the picture: the bars go at once instead of waiting out the hide delay. It left
 * the window, or, in fullscreen, is pushed against the left or right edge of the screen, where there is
 * no outside to leave to. What holds the bars anyway is not asked here: this only ends the delay early.
 * Pure: `chrome.svelte.ts` gives it the timers, the events and the window's measures.
 */

import type { CountdownClock } from './hide-countdown';

/// How long the pointer may be gone first, against one that clips a corner and comes back.
export const LEAVE_GRACE_MS = 150;

/// How near a side of the screen counts as pushed against it, in CSS px. The pointer stops a device
/// pixel short of the window's width, and the width itself may be rounded.
const EDGE_PX = 2;
/// The strips along the top and the bottom of a fullscreen window that belong to the title bar and the
/// control bar, when neither is measured as taller.
const STRIP_PX = 48;
/// The corner of the macOS window buttons, with room for how far a quick pointer gets between two reports.
const BUTTONS_W = 134;
const BUTTONS_H = 72;

export interface Point {
  x: number;
  y: number;
}

/// The window a point is judged in, in CSS px.
export interface Frame {
  w: number;
  h: number;
  /// What the title bar takes from the top and the control bar from the bottom.
  top: number;
  bottom: number;
  fullscreen: boolean;
  /// macOS's own window buttons are over the page's top-left corner.
  buttons: boolean;
}

/// Pushed against the left or the right edge of the screen, clear of the title bar and the control bar.
export function atSideEdge(p: Point, f: Frame): boolean {
  if (!f.fullscreen) return false;
  if (p.y < Math.max(f.top, STRIP_PX) || p.y >= f.h - Math.max(f.bottom, STRIP_PX)) return false;
  return p.x < EDGE_PX || p.x >= f.w - EDGE_PX;
}

/**
 * Whether a leave after the pointer was last seen at `p` says it is away from the picture. Where it is
 * in doubt the ordinary delay decides: by the macOS window buttons, which take the pointer from the
 * page; in fullscreen, over the top or the bottom, where the menu bar or the Dock comes down over it.
 */
export function leaveCounts(p: Point, f: Frame): boolean {
  if (f.buttons && p.x < BUTTONS_W && p.y < BUTTONS_H) return false;
  if (!f.fullscreen) return true;
  const upright = Math.min(p.y, f.h - p.y);
  return upright >= STRIP_PX || upright >= Math.min(p.x, f.w - p.x);
}

export class PointerAway {
  private timer: unknown;
  /// Which of the two the timer runs for: they are called off by different things.
  private why: 'left' | 'edge' | null = null;
  /// A button is down: what is being dragged goes on outside the window.
  private held = false;
  /// The last pointer was a finger, which leaves at every release.
  private touch = false;

  constructor(
    private readonly clock: Pick<CountdownClock, 'setTimer' | 'clearTimer'>,
    private readonly gone: () => void,
  ) {}

  /// Every press, move and release: a move also tells of a release the system's window drag kept.
  seen(e: { buttons: number; pointerType: string }) {
    this.held = e.buttons !== 0;
    this.touch = e.pointerType === 'touch';
    if (this.held) this.cancel();
  }

  left(p: Point, f: Frame) {
    this.cancel();
    if (this.held || this.touch || !leaveCounts(p, f)) return;
    this.start('left');
  }

  entered() {
    this.cancel();
  }

  /// A move over the player. True when it is along the side edge, which raises nothing. `free`: not over
  /// a bar or a menu, and nothing holds the bars up.
  moved(p: Point, f: Frame, free: boolean): boolean {
    if (free && !this.held && !this.touch && atSideEdge(p, f)) {
      if (this.why === null) this.start('edge');
      return true;
    }
    // Not a leave: the frame's last move is reported after it, and only `entered` says the pointer is back.
    if (this.why === 'edge') this.cancel();
    return false;
  }

  /// The bars were asked for by something else, or the pointer is in another window of ours.
  cancel() {
    if (this.why !== null) this.clock.clearTimer(this.timer);
    this.timer = undefined;
    this.why = null;
  }

  private start(why: 'left' | 'edge') {
    this.why = why;
    this.timer = this.clock.setTimer(() => {
      this.timer = undefined;
      this.why = null;
      this.gone();
    }, LEAVE_GRACE_MS);
  }
}
