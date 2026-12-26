/**
 * Does the control row still hold everything, with previous / play / next where they belong? The
 * arithmetic of `Controls`: every number is a measured width in CSS pixels, and none is read from a
 * layout the answer itself would change.
 *
 * With the transport in the middle the row is a `1fr auto 1fr` grid, and a side cluster that needs
 * more than half of what the transport leaves pushes it off center. With the transport first it is
 * one flex row, and what a narrow row costs is the left cluster running into the right one.
 */

export interface RowFit {
  avail: number;
  /// Previous, play and next with their gaps.
  center: number;
  /// The left cluster **with the volume slider in the row**, whether or not it is there now.
  left: number;
  /// The right cluster as it is drawn: folded or not.
  right: number;
  /// Where the transport is.
  transport: 'center' | 'left';
  /// Transport first: what stands between the transport and the left cluster.
  lead: number;
}

/// Transport first: the least the left cluster keeps from the right one. The same as from the
/// transport, so a row at the switch point is evenly spaced.
export const ROW_BREATH = 14;

/// The right cluster folds into one button: at its full width it no longer leaves the transport on
/// the row's center.
export function rightFolds(avail: number, center: number, rightFull: number): boolean {
  return avail > 0 && rightFull > 0 && avail - center < 2 * rightFull;
}

/// The slider leaves the row for a popup over the mute button: when the left cluster would push the
/// transport off center, or (transport first) come within `ROW_BREATH` of the right one.
export function sliderFolds(fit: RowFit): boolean {
  if (fit.avail <= 0 || fit.left <= 0) return false;
  if (fit.transport === 'left') {
    return fit.avail < fit.center + fit.lead + fit.left + ROW_BREATH + fit.right;
  }
  return fit.avail - fit.center < 2 * fit.left;
}

/// How far the transport's center stands from the row's, with the transport in the middle; for the
/// tests. Positive is to the right.
export function centerDrift(avail: number, center: number, left: number, right: number): number {
  const free = avail - center;
  if (left <= free / 2 && right <= free / 2) return 0;
  // A column that needs more than its half is as wide as its content; the other takes what remains,
  // and no less than its own content.
  const leftColumn = left > free / 2 ? left : Math.max(left, free - right);
  return leftColumn + center / 2 - avail / 2;
}
