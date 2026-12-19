/**
 * Which of a plugin's buttons are drawn with round ends: those beside a compact select, which is round itself, and
 * those of a title's page (`Node.svelte` tells its rows so). The title's page by its place and not by the selects in
 * it: they come once the film's tracks are known, and a button must not change its shape then, nor from one film to
 * another. A row with a field or a full select in it is a row of rectangles, and its buttons are too.
 */
interface Kid {
  readonly tag: string | null;
  readonly props: Readonly<Record<string, unknown>>;
}

/** Whether a row of these draws its buttons round; `titled`, it stands in a title's page. Asked once for the row. */
export function roundRow(kids: readonly Kid[], titled: boolean): boolean {
  const select = (compact: boolean) => kids.some((kid) => kid.tag === 'fp-select' && (kid.props.compact === true) === compact);
  // First: a compact select that comes later must not turn them round.
  if (select(false) || kids.some((kid) => kid.tag === 'fp-input' || kid.tag === 'fp-tabs')) return false;
  return titled || select(true);
}
