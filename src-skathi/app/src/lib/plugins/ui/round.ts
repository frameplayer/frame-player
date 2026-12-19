/**
 * Which of a plugin's buttons are drawn with round ends: those of a row of a title's page, and those beside a
 * compact select, which is round itself. The title's page by its place and not by the selects in it: they come
 * once the film's tracks are known, and a button must not change its shape then, nor from one film to another.
 */
interface Placed {
  readonly tag: string | null;
  readonly parent?: Placed | null;
  readonly kids: readonly { readonly tag: string | null; readonly props: Readonly<Record<string, unknown>> }[];
}

/** Whether a button standing in `holder` is round. */
export function roundIn(holder: Placed | null): boolean {
  if (holder?.tag === 'fp-detail') return true;
  if (holder?.tag !== 'fp-row') return false;
  return holder.parent?.tag === 'fp-detail' || holder.kids.some((kid) => kid.tag === 'fp-select' && kid.props.compact === true);
}
