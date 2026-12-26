/**
 * A line of facts about one thing (`S01E04`, `29:40 left`) kept as its parts.
 *
 * The page draws the separator itself (`Parts.svelte`): a "·" in a string is
 * drawn by the chosen face, at a different height in each. Only a text-only place
 * joins the parts, with `plainLine`: tooltips (`data-tip`), `aria-label`s, a
 * field's placeholder, the clipboard, the issue report, logs.
 * `separators.test.ts` holds the rest of the page to it.
 */

/** What may be handed in: a fact that is missing is simply absent. */
export type Part = string | number | null | undefined | false;

/** The parts that are there, in order. */
export function parts(...items: readonly Part[]): string[] {
  return items.filter((p): p is string | number => p !== null && p !== undefined && p !== false && p !== '').map(String);
}

/** The separator a text-only place gets in place of the drawn one. */
export const PLAIN_SEP = ' · ';

/** The line for a place that can only hold text. */
export function plainLine(line: readonly Part[]): string {
  return parts(...line).join(PLAIN_SEP);
}
