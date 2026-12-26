/**
 * Playback speed: the values a step lands on. A fixed ladder, not a factor: 1.25× steps give 1.56 and 1.95, and
 * no way back to 1.5. A speed that is not on it (set by a room, or by mpv.conf) steps to the nearest rung.
 */

export const SPEED_LADDER = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const;
export const SPEED_MIN = SPEED_LADDER[0];
export const SPEED_MAX = SPEED_LADDER[SPEED_LADDER.length - 1];

/// Rungs closer than this to the current speed count as "here".
const EPS = 0.005;

/// The next rung above (`dir` 1) or below (`dir` -1) `from`; the ends of the ladder stay.
export function nextSpeed(from: number, dir: 1 | -1): number {
  if (dir > 0) return SPEED_LADDER.find((s) => s > from + EPS) ?? SPEED_MAX;
  return [...SPEED_LADDER].reverse().find((s) => s < from - EPS) ?? SPEED_MIN;
}

/// Clamped and rounded to hundredths, which is what the readouts print.
export function clampSpeed(v: number): number {
  return Math.round(Math.max(SPEED_MIN, Math.min(SPEED_MAX, v)) * 100) / 100;
}
