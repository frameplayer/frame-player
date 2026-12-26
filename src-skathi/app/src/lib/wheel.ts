/**
 * What a wheel event over the video asks for: volume, a seek, a zoom, a move of the zoomed picture, or nothing yet.
 * Pure; `input.svelte.ts` owns the timer that ends a gesture.
 *
 * The gesture's channel is chosen once and held, or diagonal finger motion makes seeking bleed into volume. Shift
 * pressed or released part-way re-decides it.
 */

import { WHEEL_ZOOM_STEP } from './zoom-step';

/// What the vertical wheel does. Shift+wheel does the other one of the volume and the seek, and the volume where
/// the wheel zooms.
export type WheelMode = 'volume' | 'seek' | 'zoom';

/// What an event came from, where the system says (macOS, `scrollSource` in `$host/input`): two fingers on a
/// trackpad, with the momentum after them, or a wheel, in pixels (`smooth`) or in notches. Null where it does not
/// (Windows).
export type WheelSource = 'began' | 'moved' | 'ended' | 'momentum' | 'smooth' | 'notch';

/// `pan` moves the zoomed picture with the fingers. `scrub` is a real horizontal delta, at the continuous rate.
/// `notch` is a vertical wheel asked to seek, at the viewer's seconds per notch.
export type WheelChannel = 'volume' | 'scrub' | 'notch' | 'zoom' | 'pan';

/// `zoom` is in the log2 units of `zoomAt`, positive in; `pan` is in pixels.
export type WheelResult = { volume: number } | { seek: number } | { zoom: number } | { pan: { x: number; y: number } } | null;

/**
 * The mode an event is read in: over a control that control's, elsewhere the viewer's choice, but the volume where
 * there is no picture to zoom. A television gets the volume alone.
 */
export function wheelModeFor(chosen: WheelMode, over: 'seekbar' | 'volume' | null, canZoom: boolean, remote: boolean): WheelMode {
  if (remote || over === 'volume') return 'volume';
  if (over === 'seekbar') return 'seek';
  return chosen === 'zoom' && !canZoom ? 'volume' : chosen;
}

/**
 * How an event's deltas relate to the hand that made them, per axis of the wheel the hand turned, not of the event:
 * a Shift-held vertical wheel may arrive as `deltaX`.
 *
 * `invertedX`/`invertedY`: the delta is turned around, by "natural scrolling" or by the viewer, so an upward
 * gesture arrives as `deltaY > 0`. `reverseX`/`reverseY` are the viewer's own reverse alone, for the deltas no
 * system turns around: the pan, and Shift+wheel's `deltaY`.
 *
 * `sensX`/`sensY` scale the deltas, but not the notch seek's, whose seconds are a setting of their own, nor the
 * pan's: the picture goes as far as the fingers do.
 */
export interface WheelFeel {
  invertedX: boolean;
  invertedY: boolean;
  reverseX: boolean;
  reverseY: boolean;
  sensX: number;
  sensY: number;
}

/// What the viewer set per axis: turn it around on top of what the system says, and how fast it goes, in percent.
export interface WheelPrefs {
  reverseX: boolean;
  reverseY: boolean;
  sensX: number;
  sensY: number;
}

export const DEFAULT_WHEEL_PREFS: WheelPrefs = { reverseX: false, reverseY: false, sensX: 100, sensY: 100 };

/// The sensitivity slider's stops, in percent. Uneven: a free-spinning thumb wheel wants far below 100, and above
/// it nobody can tell 130 from 140.
export const WHEEL_SENS_STEPS = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 120, 150, 200, 250, 300, 400] as const;

export function wheelSensIndex(pct: number): number {
  let best = 0;
  for (let i = 1; i < WHEEL_SENS_STEPS.length; i++) {
    if (Math.abs(WHEEL_SENS_STEPS[i] - pct) < Math.abs(WHEEL_SENS_STEPS[best] - pct)) best = i;
  }
  return best;
}

/// A kept sensitivity is one of the slider's stops. Not through `Number()`, which takes `null`, `""` and `true` for
/// 0 or 1.
export function cleanSens(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? WHEEL_SENS_STEPS[wheelSensIndex(value)] : 100;
}

/**
 * Whether the system turned this event around, as `webkitDirectionInvertedFromDevice` says per event, which follows
 * the device it came from. Skathi passes the flag through on macOS; where it is missing (Windows, an event the page
 * makes itself) the platform's usual answer stands.
 */
export function systemInverted(e: { webkitDirectionInvertedFromDevice?: unknown }, fallback: boolean): boolean {
  const flag = e.webkitDirectionInvertedFromDevice;
  return typeof flag === 'boolean' ? flag : fallback;
}

export function wheelFeel(inverted: boolean, p: WheelPrefs): WheelFeel {
  return {
    invertedX: inverted !== p.reverseX,
    invertedY: inverted !== p.reverseY,
    reverseX: p.reverseX,
    reverseY: p.reverseY,
    sensX: p.sensX / 100,
    sensY: p.sensY / 100,
  };
}

const unitScale = (deltaMode: number) => (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  /// 0: pixels, 1: lines, 2: pages.
  deltaMode: number;
  shiftKey: boolean;
  source?: WheelSource | null;
}

const fromFingers = (e: WheelInput) => e.source === 'began' || e.source === 'moved' || e.source === 'ended' || e.source === 'momentum';

// Volume accumulates by delta: a trackpad fires dozens of tiny events per gesture. The quantum is small, or the
// trackpad would stay silent until a whole step accumulates; a notch of 100 px keeps the familiar 5 units.
export const PX_PER_VOLUME_UNIT = 20;
// So a wheel notch tilted sideways (100 px) gives the same 5 s as an arrow key.
export const PX_PER_SEEK_SECOND = 20;
/// One notch of a mouse wheel.
export const NOTCH_PX = 100;
/// What the slowest notch counts for in a zoom: macOS reports one as a few pixels, which would be a zoom nobody sees.
export const SLOW_NOTCH_PX = 50;

/// Shift held over a vertical wheel is its horizontal scroll, and it arrives as `deltaY` with `shiftKey` set. Only
/// when the event brings no horizontal delta of its own: a tilt wheel and a swipe are already right.
function shiftedOf(e: WheelInput) {
  return e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX);
}

/**
 * Skathi on Windows (`sideways`) hands a Shift-held vertical wheel over as `deltaX`, down being `deltaX > 0`; this
 * puts it back into the shape the rest of the file reads. A tilt wheel or a sideways swipe with Shift held comes
 * the same way and cannot be told apart.
 */
export function unshiftSideways(e: WheelInput, sideways: boolean): WheelInput {
  if (!sideways || !e.shiftKey || e.deltaY !== 0 || e.deltaX === 0) return e;
  return { deltaX: 0, deltaY: e.deltaX, deltaMode: e.deltaMode, shiftKey: true };
}

/**
 * Which channel an event opens. `null` while the motion is too small to tell: the first events of a gesture can
 * point the wrong way.
 *
 * `pans`: two fingers on a trackpad over a zoomed picture. They move it, unless the wheel is set to zoom, where
 * only a sideways swipe does, or Shift is held. In zoom mode Shift is the volume on either axis: macOS turns a
 * Shift-held wheel sideways.
 */
export function wheelChannel(e: WheelInput, mode: WheelMode, pans = false): WheelChannel | null {
  const ax = Math.abs(e.deltaX);
  const ay = Math.abs(e.deltaY);
  if (mode === 'zoom' && e.shiftKey) return 'volume';
  if (pans && !e.shiftKey && mode !== 'zoom') return ax || ay ? 'pan' : null;
  if (shiftedOf(e)) return mode === 'seek' ? 'volume' : 'notch';
  if (Math.max(ax, ay) < 2) return null;
  if (ax > ay) return pans && !e.shiftKey ? 'pan' : 'scrub';
  return mode === 'seek' ? 'notch' : mode;
}

/** One gesture's state: the locked channel and what has been collected towards the next whole unit. */
export class WheelGesture {
  channel: WheelChannel | null = null;
  /// The lock came from Shift rather than from the event's own deltas, so that letting Shift go can unlock it.
  shifted = false;
  /// The mode the lock was taken under: the pointer moving onto a control changes it mid-gesture.
  private mode: WheelMode | null = null;
  private accum = 0;
  /// The gesture is fingers on a trackpad, and whether they are still down.
  private fingers = false;
  private down = false;
  /// It may move the picture. Asked once, so that zooming in during a swipe does not turn its rest into a pan.
  private pans = false;
  private control = false;

  reset() {
    this.channel = null;
    this.shifted = false;
    this.mode = null;
    this.accum = 0;
    this.fingers = false;
    this.down = false;
    this.pans = false;
    this.control = false;
  }

  /// No event for a while: the end of a gesture, unless fingers rest on the trackpad, which sends nothing.
  idle() {
    if (!this.down) this.reset();
  }

  /// The host says the fingers left the trackpad. A gesture whose events say what they came from holds its meaning
  /// through the momentum that follows. The last of its own may have gone elsewhere (a menu under the pointer), so
  /// `idle` may end it now.
  lifted() {
    this.down = false;
    if (!this.fingers) this.reset();
  }

  /**
   * `zoomed`: the picture is zoomed in and the pointer is over it. `control`: it is over the seekbar or the volume
   * slider. `canSeek` is false with nothing to seek in: the gesture still locks, so it does not turn into volume.
   */
  feed(e: WheelInput, mode: WheelMode, notchSeconds: number, feel: WheelFeel, canSeek: boolean, zoomed = false, control = false): WheelResult {
    const scale = unitScale(e.deltaMode);
    const fingers = fromFingers(e);
    // Fingers put down anew, or another device: another gesture.
    if (e.source === 'began' || fingers !== this.fingers) {
      this.reset();
      // Momentum of a swipe that began over something else is not this gesture's to take.
      if (e.source === 'momentum') return null;
      this.fingers = fingers;
      this.pans = fingers && zoomed && !e.shiftKey;
    }
    this.down = e.source === 'began' || e.source === 'moved';
    const shifted = mode === 'zoom' || this.pans ? e.shiftKey : shiftedOf(e);
    // Shift, or the pointer crossing onto a control, is an explicit ask rather than the diagonal noise the lock
    // exists for. The accumulator goes with the channel, or the fraction already collected lands as volume. None of
    // them touches momentum, which no hand is on, and the setting or the zoom changing does not turn a pan into
    // volume.
    const held = this.channel !== null && e.source === 'momentum';
    const asked = shifted !== this.shifted || control !== this.control;
    if (!held && (asked || (mode !== this.mode && this.channel !== 'pan'))) {
      this.shifted = shifted;
      this.mode = mode;
      this.control = control;
      this.channel = null;
      this.accum = 0;
    }
    if (this.channel === null) {
      this.channel = wheelChannel(e, mode, this.pans && !control);
      if (this.channel === null) return null;
    }

    if (this.channel === 'pan') {
      // The content goes against the delta, as a page's does.
      const x = e.deltaX * scale * (feel.reverseX ? 1 : -1);
      const y = e.deltaY * scale * (feel.reverseY ? 1 : -1);
      return x || y ? { pan: { x: x || 0, y: y || 0 } } : null;
    }

    if (this.channel === 'zoom') {
      const px = e.deltaY * scale;
      if (!px) return null;
      // Nothing is collected: a trackpad's small deltas add up smoothly. One event is never more than the notch
      // Ctrl+wheel zooms by.
      const size = Math.max(e.source === 'notch' ? SLOW_NOTCH_PX : 0, Math.min(NOTCH_PX, Math.abs(px)));
      const up = feel.invertedY ? px > 0 : px < 0;
      return { zoom: ((up ? size : -size) / NOTCH_PX) * WHEEL_ZOOM_STEP * feel.sensY };
    }

    if (this.channel === 'scrub') {
      if (!canSeek) return null;
      // Turned around by "natural scrolling", a rightward gesture arrives as deltaX < 0. With Shift held it is the
      // vertical wheel the engine turned sideways, so that wheel's reverse and rate.
      const vertical = e.shiftKey;
      const inverted = vertical ? feel.invertedY : feel.invertedX;
      const sens = vertical ? feel.sensY : feel.sensX;
      this.accum += (inverted ? -e.deltaX : e.deltaX) * scale * sens;
      const secs = Math.trunc(this.accum / PX_PER_SEEK_SECOND);
      if (!secs) return null;
      this.accum -= secs * PX_PER_SEEK_SECOND;
      return { seek: secs };
    }

    // A Shift-held wheel in zoom mode, turned sideways by macOS, keeps its sign.
    const sideways = this.mode === 'zoom' && e.shiftKey && Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const py = (sideways ? e.deltaX : e.deltaY) * scale;
    if (this.channel === 'notch') {
      if (!canSeek) return null;
      // Shift+wheel goes the browsers' way: down is right, hence forward, whatever "natural scrolling" says; only
      // the viewer's own reverse applies. A plain vertical wheel goes the way it goes for volume, up is more, which
      // is also mpv's binding. No sensitivity: the seconds per notch are their own setting.
      this.accum += shifted ? (feel.reverseY ? -py : py) : feel.invertedY ? py : -py;
      const pxPerSecond = NOTCH_PX / notchSeconds;
      const secs = Math.trunc(this.accum / pxPerSecond);
      if (!secs) return null;
      this.accum -= secs * pxPerSecond;
      return { seek: secs };
    }

    // Turned around by "natural scrolling", an upward gesture is deltaY > 0.
    this.accum += (feel.invertedY ? py : -py) * feel.sensY;
    const steps = Math.trunc(this.accum / PX_PER_VOLUME_UNIT);
    if (!steps) return null;
    this.accum -= steps * PX_PER_VOLUME_UNIT;
    return { volume: steps };
  }
}

/**
 * The wheel as playback speed: one rung of the ladder per notch, up (or right) is faster, small deltas collected.
 * Each axis follows its own rule.
 */
export class SpeedWheel {
  private accum = 0;

  reset() {
    this.accum = 0;
  }

  /// Rungs to move: positive is faster.
  feed(e: WheelInput, feel: WheelFeel): number {
    const scale = unitScale(e.deltaMode);
    const ax = Math.abs(e.deltaX);
    const ay = Math.abs(e.deltaY);
    let px: number;
    if (ay >= ax) px = (feel.invertedY ? e.deltaY : -e.deltaY) * feel.sensY;
    // A vertical wheel the system turned sideways because Shift is held.
    else if (e.shiftKey) px = (feel.invertedY ? e.deltaX : -e.deltaX) * feel.sensY;
    else px = (feel.invertedX ? -e.deltaX : e.deltaX) * feel.sensX;
    this.accum += px * scale;
    const steps = Math.trunc(this.accum / NOTCH_PX);
    if (!steps) return 0;
    this.accum -= steps * NOTCH_PX;
    return steps;
  }
}

/// Not Ctrl alone (the zoom) and not Shift alone (the other axis).
export type SpeedWheelMod = 'off' | 'alt' | 'ctrlShift';

export function speedModHeld(e: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }, mod: SpeedWheelMod): boolean {
  if (mod === 'alt') return e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
  if (mod === 'ctrlShift') return e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  return false;
}


/// A gesture ends when no event has come for this long, as in Skathi.
export const RAIL_GESTURE_GAP_MS = 180;
/// An event decides a gesture's direction by itself when one part is at least twice the other and this long; one
/// that does not is added up with the next, and the sum decides once it has traveled `RAIL_DECIDE_PX` (|x| + |y|).
export const RAIL_CLEAR_PX = 4;
export const RAIL_DECIDE_PX = 40;

/**
 * Which way a wheel gesture over a home rail goes: `across` (the rail) or `down` (the page), decided once and held
 * to its end. What it traveled before is handed over with the decision. The page decides it because Skathi moves a
 * box that scrolls only sideways by the vertical delta as well.
 *
 * One for all the rails on screen: a page scrolled under a still pointer brings one rail after another there, and a
 * gesture undecided again at each would stop at every shelf. So one that was down over one rail is down over the
 * next (`elsewhere` too), and one a rail took across stays that rail's.
 */
export class RailWheel<T> {
  private axis: 'across' | 'down' | null = null;
  private owner: T | null = null;
  private last = -Infinity;
  private x = 0;
  private y = 0;

  private arrive(now: number, began: boolean) {
    if (began || now - this.last > RAIL_GESTURE_GAP_MS) {
      this.axis = null;
      this.owner = null;
      this.x = 0;
      this.y = 0;
    }
    this.last = now;
  }

  /// An event that came to the page outside every rail. `began`: the system says that a gesture begins with it
  /// (`scrollSource`), however short the pause before.
  elsewhere(now: number, began = false) {
    this.arrive(now, began);
    this.axis ??= 'down';
  }

  /// A rail left the page: what is left of its swipe across goes to the rail under the pointer.
  leave(rail: T) {
    if (this.owner === rail) this.owner = null;
  }

  /// Across it moves `rail`, the one that took the gesture; down, what is under the pointer now.
  route(over: T, dx: number, dy: number, now: number, began = false): { way: 'across' | 'down' | null; by: number; rail: T } {
    this.arrive(now, began);
    if (this.axis === 'across') return { way: 'across', by: dx, rail: this.owner ?? over };
    if (this.axis === 'down') return { way: 'down', by: dy, rail: over };
    this.x += dx;
    this.y += dy;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ax >= RAIL_CLEAR_PX && ax >= 2 * ay) this.axis = 'across';
    else if (ay >= RAIL_CLEAR_PX && ay >= 2 * ax) this.axis = 'down';
    else if (Math.abs(this.x) + Math.abs(this.y) >= RAIL_DECIDE_PX) this.axis = Math.abs(this.x) > Math.abs(this.y) ? 'across' : 'down';
    else return { way: null, by: 0, rail: over };
    this.owner = over;
    return { way: this.axis, by: this.axis === 'across' ? this.x : this.y, rail: over };
  }
}
