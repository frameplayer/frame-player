/**
 * Which of a plugin's buttons are drawn with round ends: those beside a compact select, which is round
 * itself, and those of a title's page. The latter by their place and not by the selects: those come once the
 * film's tracks are known, and a button must not change its shape then. A row with a field or a full select
 * is a row of rectangles.
 */
interface Kid {
  readonly tag: string | null;
  readonly props: Readonly<Record<string, unknown>>;
}

/** `titled`: the row stands in a title's page. */
export function roundRow(kids: readonly Kid[], titled: boolean): boolean {
  const select = (compact: boolean) => kids.some((kid) => kid.tag === 'fp-select' && (kid.props.compact === true) === compact);
  // First: a compact select that comes later must not turn them round.
  if (select(false) || kids.some((kid) => kid.tag === 'fp-input' || kid.tag === 'fp-tabs')) return false;
  return titled || select(true);
}
