/**
 * How wide the sheet a plugin's page stands in has to be. A page of cards, tabs or a title's page needs the
 * catalog's width; one without any (a sign-in, a pairing code, a message) is a form, and a wide sheet would
 * leave it floating in empty space. Decided from what is drawn, so a plugin has nothing to say about it.
 *
 * Pure.
 */

/** The tags that need the catalog's width: cards in columns or in a row, a row of tabs, a title's page. */
export const WIDE_TAGS: ReadonlySet<string> = new Set(['fp-grid', 'fp-shelf', 'fp-list', 'fp-tabs', 'fp-detail']);

export interface Shaped {
  readonly tag: string | null;
  readonly kids: readonly Shaped[];
}

/** Whether anything under `root` (the surface itself, or any node) needs the wide sheet. */
export function needsWidth(root: Shaped): boolean {
  const stack: Shaped[] = [...root.kids];
  while (stack.length) {
    const node = stack.pop() as Shaped;
    if (node.tag !== null && WIDE_TAGS.has(node.tag)) return true;
    // A card stands only in a grid, a shelf or a list, which said yes already.
    for (const kid of node.kids) stack.push(kid);
  }
  return false;
}
