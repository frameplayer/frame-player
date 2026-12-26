/**
 * Keeping in step with the room by **nudging speed, not by seeking**: an exact seek on a file with
 * a long GOP takes ~1.9 s, which would leave the player further out of step than it was, while a
 * few percent of speed is inaudible (mpv keeps the pitch).
 *
 * - |drift| ≤ deadband: nothing (`deadbandFor`).
 * - ≤ 2 s: nudge the speed, aiming to erase it over ~10 s.
 * - > 2 s: one seek.
 */

/**
 * The band inside which the difference is left alone, from how well the clock is known: two clients
 * each uncertain by `u` can be `2u` apart while both are right. The floor is where the correction
 * falls under half a percent of speed, which `speedChanged` declines to write.
 */
export const MAX_DEADBAND_S = 0.15;
export const MIN_DEADBAND_S = 0.04;

export function deadbandFor(uncertaintyMs: number): number {
  // Nothing measured yet: briefly loose beats correcting against an offset of zero.
  if (!Number.isFinite(uncertaintyMs)) return MAX_DEADBAND_S;
  return Math.min(MAX_DEADBAND_S, Math.max(MIN_DEADBAND_S, (2 * uncertaintyMs) / 1000));
}

/** Past this, a seek is cheaper than the time spent catching up. */
export const HARD_SEEK_S = 2;

/**
 * Past this, a *paused* room seeks instead: there is no speed to nudge, and everybody is looking at
 * whether it is the same still frame.
 */
export const PAUSED_TOLERANCE_S = 0.25;

/** How long a nudge aims to take to erase the drift it is correcting. */
export const CATCHUP_S = 10;

/** The most the speed may be bent, either way. */
export const MAX_ADJUST = 0.1;

/** What the player should do about the difference it has measured. */
export type Correction =
  | { do: 'nothing' }
  /** Write this speed to mpv. Already includes the room's own speed. */
  | { do: 'speed'; speed: number }
  /** Seek to the room's position. */
  | { do: 'seek' };

/**
 * Decide what to do about being `drift` seconds away from where the room is: *local minus target*,
 * positive when this player is ahead.
 *
 * `frame`, while paused: the length of one frame, when the room is to be met to the frame. More
 * than half a frame away is another frame. The caller asks for it once per paused revision: an
 * exact seek lands up to a frame past its target, and would land there again.
 */
export function correctionFor(
  drift: number,
  roomSpeed: number,
  paused: boolean,
  deadband: number,
  frame?: number,
): Correction {
  if (!Number.isFinite(drift)) return { do: 'nothing' };
  const size = Math.abs(drift);

  if (paused) {
    const tolerance = frame && frame > 0 ? Math.min(frame / 2, PAUSED_TOLERANCE_S) : PAUSED_TOLERANCE_S;
    return size > tolerance ? { do: 'seek' } : { do: 'nothing' };
  }
  if (size > HARD_SEEK_S) return { do: 'seek' };
  if (size <= deadband) return { do: 'nothing' };

  // Proportional rather than a fixed step, so it settles instead of hunting around the deadband.
  const adjust = clamp(-drift / CATCHUP_S, -MAX_ADJUST, MAX_ADJUST);
  return { do: 'speed', speed: round2(roomSpeed * (1 + adjust)) };
}

/**
 * Whether a speed write is worth making: rewriting mpv's `speed` by a hair every second is an
 * audible seam on a file with an audio filter chain.
 */
export function speedChanged(from: number, to: number): boolean {
  return Math.abs(from - to) >= 0.005;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
