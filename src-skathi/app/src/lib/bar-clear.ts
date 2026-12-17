/**
 * Keeping a subtitle line off the control bar, wherever the bar stands.
 *
 * The floating bar (bar-place.ts) can be dragged up off the window's bottom,
 * and the picture under it is then as free as the picture over it. So what a
 * line keeps clear of is the **band** the bar covers, not everything from its
 * top edge down: a line that stands clear on either side stays where the viewer
 * put it, and one the bar would cover goes to the nearer side that has room.
 *
 * **Room is counted in lines of text, not by the cue on screen.** Two lines,
 * unless the viewer dropped the line there themselves: measured by the cue, a
 * one-line cue would stand under the bar and the two-line one after it jump over
 * it. `sublines.lua` reports how tall one and two lines are in the style in
 * force (`Room`).
 *
 * Pure: the arithmetic is tested. A position is whatever the caller counts in
 * (`sub-pos` for the main line, CSS pixels for the second), growing downwards.
 */

/// What `user-data/sublines/room` says, as fractions of the window's height.
export interface Room {
  /// From the bottom of the line box to the top of the letters, one line and two.
  one: number;
  two: number;
  /// Where the frame subtitles are laid out in begins, and what 100 units of `sub-pos` span of it.
  top: number;
  range: number;
  /// The main track is plain text, so its line is where main-line.ts says.
  plain: boolean;
}

/// `user-data/sublines/room`, or null while nothing has been measured. mpv
/// keeps `user-data` as a node, so the string arrives in quotes.
export function parseRoom(value: string): Room | null {
  const parts = value.trim().replace(/^"|"$/g, '').trim().split(/\s+/).map(Number);
  if (parts.length !== 5 || parts.some((n) => !Number.isFinite(n))) return null;
  const [one, two, top, range, plain] = parts;
  if (one <= 0 || two <= one || range <= 0) return null;
  return { one, two, top, range, plain: plain === 1 };
}

/// The band the control bar covers, in CSS pixels from the window's top.
export interface Band {
  top: number;
  bottom: number;
}

/// Where a line may stand: `above` is the lowest place over the bar, `under` the
/// highest one below it; null where there is no room.
export interface Sides {
  above: number | null;
  under: number | null;
}

/// The two sides for a line `need` pixels tall, as places of its bottom edge
/// between `lo` (its top may not go over it) and `hi` (nor its bottom under it).
export function bandSides(band: Band, need: number, gap: number, lo: number, hi: number): Sides {
  const above = band.top - gap;
  const under = band.bottom + gap + need;
  return { above: above - need >= lo ? above : null, under: under <= hi ? under : null };
}

/// Whether a line too tall for either side still goes over the bar: where there is more picture over it
/// than under. Over a bar near the top it would be cut by the window's edge, and is left alone instead.
export function overAnyway(band: Band, windowPx: number): boolean {
  return band.top >= windowPx - band.bottom;
}

/// The place in force for a line the viewer has at `own`.
export function clearOf(own: number, { above, under }: Sides): number {
  if (above !== null && own <= above) return own;
  if (under !== null && own >= under) return own;
  if (above === null) return under ?? own;
  if (under === null) return above;
  return own - above <= under - own ? above : under;
}

/// What a line whose place only its writer knows is placed by: the two-line sides, and the one-line
/// ones that hold instead at the very place the viewer dropped it at.
export interface Rule {
  /// Where the line's bottom reaches the window's: the settings go lower (`sub-pos` up to 150), and a line
  /// pushed out of the window is brought back into it while the bar is up.
  lowest: number;
  sides: Sides;
  drop: { pos: number; sides: Sides } | null;
}

/// Positions are kept to a tenth, and mpv answers in single precision.
const SAME_POS = 0.05;

export function underRule(own: number, { lowest, sides, drop }: Rule): number {
  const at = Math.min(own, lowest);
  const settle = (s: Sides) =>
    // Under the bar but past 100 is the viewer's to choose, never a place a line is sent to.
    clearOf(at, s.under !== null && s.under > 100 && at < s.under ? { ...s, under: null } : s);
  // The drop stands only while one line is still clear there: a larger text may have outgrown it.
  if (drop && Math.abs(own - drop.pos) < SAME_POS && settle(drop.sides) === at) return at;
  return settle(sides);
}

export function sameRule(a: Rule | null, b: Rule | null, step: number): boolean {
  if (a === null || b === null) return a === b;
  return (
    Math.abs(a.lowest - b.lowest) < step &&
    sameSides(a.sides, b.sides, step) &&
    a.drop?.pos === b.drop?.pos &&
    sameSides(a.drop?.sides ?? null, b.drop?.sides ?? null, step)
  );
}

/// Whether two answers are near enough to be one: each is a property write that
/// re-renders the subtitle.
export function sameSides(a: Sides | null, b: Sides | null, step: number): boolean {
  if (a === null || b === null) return a === b;
  const near = (x: number | null, y: number | null) =>
    x === null || y === null ? x === y : Math.abs(x - y) < step;
  return near(a.above, b.above) && near(a.under, b.under);
}
