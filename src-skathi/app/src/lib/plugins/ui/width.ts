/**
 * How wide the sheet a plugin's page stands in has to be. A page of cards, tabs or a title's page needs the
 * catalog's width; one without any (a sign-in, a pairing code, a message) is a form, and a wide sheet would
 * leave it floating in empty space. Decided from what is drawn, so a plugin has nothing to say about it.
 *
 * The same reading says when there is no page yet: only a spinner, or nothing (`shapeOf`), which is what the
 * sheet keeps its frame through (`../frame.ts`).
 *
 * Pure.
 */

/** The tags that need the catalog's width: cards in columns or in a row, a row of tabs, a title's page. */
export const WIDE_TAGS: ReadonlySet<string> = new Set(['fp-grid', 'fp-shelf', 'fp-list', 'fp-tabs', 'fp-detail']);

export interface Shaped {
  readonly tag: string | null;
  readonly kids: readonly Shaped[];
  readonly text?: string;
  readonly props?: Readonly<Record<string, unknown>>;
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

/** Whether the page begins with a title's wide picture, which is drawn from the top of the sheet's body. */
export function startsWithArt(root: Shaped): boolean {
  let at: Shaped | undefined = root.kids[0];
  while (at?.tag === 'fp-stack' || at?.tag === 'fp-form') at = at.kids[0];
  return at?.tag === 'fp-detail' && !!at.props?.backdrop;
}

/**
 * What stands on a surface. `empty`: nothing, or a spinner; `words`: nothing but text beside it, which is a page
 * of its own or the word for one on its way; `form`: anything else that needs no wide sheet.
 */
export type PageShape = 'empty' | 'words' | 'form' | 'wide';

/** What only holds other tags, or stands between them, or turns. */
const BARE: ReadonlySet<string | null> = new Set([null, 'fp-stack', 'fp-row', 'fp-divider', 'fp-spinner']);
const WORDS: ReadonlySet<string | null> = new Set(['fp-text', 'fp-heading', 'fp-progress']);

export function shapeOf(root: Shaped): PageShape {
  if (needsWidth(root)) return 'wide';
  let shape: PageShape = 'empty';
  const stack: Shaped[] = [...root.kids];
  while (stack.length) {
    const node = stack.pop() as Shaped;
    if (!BARE.has(node.tag) && !WORDS.has(node.tag)) return 'form';
    // A text tag is as empty as what is in it.
    if (node.tag === 'fp-progress' || (node.tag === null && node.text?.trim())) shape = 'words';
    stack.push(...node.kids);
  }
  return shape;
}
