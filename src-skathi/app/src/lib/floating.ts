/**
 * Placing a floating box inside the window, by three rules in order: flip to the other side of the
 * anchor when the preferred one has no room, shift along the other axis to stay inside, and cut the
 * box down when it is taller than the space left. In CSS pixels relative to the viewport.
 */

/// Margin kept between a floating box and the window edge.
const PAD = 8;

export interface Flipped {
  /// Where the box starts on this axis.
  pos: number;
  /// True when it ended up on the near side of the anchor (above / left of it).
  before: boolean;
  /// How much room the chosen side has — the box's cap when it does not fit.
  room: number;
}

/**
 * Pick a side of the anchor and place the box on it. `near`/`far` are the anchor's two edges on
 * this axis. The preferred side when the box fits there, else the other if it fits, else the
 * roomier of the two.
 */
export function flipAxis(opts: {
  near: number;
  far: number;
  size: number;
  limit: number;
  gap?: number;
  pad?: number;
  preferBefore: boolean;
}): Flipped {
  const { near, far, size, limit, preferBefore } = opts;
  const gap = opts.gap ?? 0;
  const pad = opts.pad ?? PAD;

  const roomBefore = near - gap - pad;
  const roomAfter = limit - pad - (far + gap);
  const fitsBefore = size <= roomBefore;
  const fitsAfter = size <= roomAfter;

  let before = preferBefore ? fitsBefore || !fitsAfter : !fitsAfter && fitsBefore;
  // Neither fits: the roomier one, so the box is cut as little as possible.
  if (!fitsBefore && !fitsAfter) before = roomBefore > roomAfter;

  const room = before ? roomBefore : roomAfter;
  const pos = before ? Math.max(pad, near - gap - size) : far + gap;
  return { pos, before, room };
}

/**
 * Place a box at a point: the context menu, on the vertical axis. Under the point when it fits
 * there, over it when only that side has room, and slid up when neither has. Only a box taller than
 * the window is cut, and it then has the whole height.
 */
export function pointAxis(point: number, size: number, limit: number, pad = PAD): { pos: number; room: number } {
  const room = limit - 2 * pad;
  const side = flipAxis({ near: point, far: point, size, limit, pad, preferBefore: false });
  return { pos: shiftAxis(size <= side.room ? side.pos : point, size, limit, pad), room };
}

/**
 * Slide the box along an axis until it is inside, as close to where it wanted to be as possible.
 * One wider than the window stays at the near edge: the start of a menu item is worth more than its
 * end.
 */
export function shiftAxis(want: number, size: number, limit: number, pad = PAD): number {
  const max = limit - pad - size;
  if (max < pad) return pad;
  return Math.min(Math.max(want, pad), max);
}

/**
 * How wide the seekbar's hover preview may be. Above the bar it has the space up to the window's
 * top less the lines under the frame; across, the bar itself, which clamps the popup. In the mini
 * player (down to 240×135) both bind: the frame keeps its aspect and shrinks to whichever runs out
 * first.
 */
export function previewWidth(opts: {
  /// The largest the frame is ever drawn, the full-window size.
  max: number;
  /// The seekbar's width: the popup is clamped inside it.
  across: number;
  /// Room from the popup's bottom edge up to the window's top.
  above: number;
  /// What the popup stacks under the frame: gaps and text lines.
  below: number;
  /// Width over height of the video.
  aspect: number;
  pad?: number;
}): number {
  const { max, across, above, below, aspect } = opts;
  const pad = opts.pad ?? PAD;
  const byHeight = Math.max(0, above - pad - below) * aspect;
  return Math.max(0, Math.floor(Math.min(max, across, byHeight)));
}

/**
 * The size of the window a floating box stands in. The settings' own window (`SettingsHost`) says
 * its size on its root, as `--win-w` and `--win-h`, while `window` still has the player's; a value
 * that is not a size leaves the player's.
 */
export function windowSize(
  own: { width: string; height: string } | null,
  player: { width: number; height: number },
): { width: number; height: number } {
  const width = own ? parseFloat(own.width) : NaN;
  const height = own ? parseFloat(own.height) : NaN;
  return width > 0 && height > 0 ? { width, height } : player;
}
