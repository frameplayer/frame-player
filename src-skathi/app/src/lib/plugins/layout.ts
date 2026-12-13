/**
 * How many cards of a plugin's page stand in a row: arithmetic over the window's width, as the
 * catalog's grid has it (its sheet is the same one), never a measurement of the page.
 *
 * Pure.
 */
import type { Shape } from './views';

/**
 * How many of a shelf's cards stand on the page before "All". Everything, when it is within the
 * shelf's limit; else as many whole rows as the limit allows, one at least: a row cut short by a
 * number reads as a row with something missing. Without a limit a shelf is one row.
 */
export function shelfShown(count: number, limit: number | null, columns: number): number {
  const most = Math.max(limit ?? columns, 1);
  if (count <= most) return count;
  return Math.max(1, Math.floor(most / columns)) * columns;
}

/** The sheet is 856px wide from a window of 904px, and narrower with the window below that. */
export function columnsFor(windowW: number): Record<Shape, number> {
  if (windowW > 903) return { poster: 5, wide: 3 };
  if (windowW > 737) return { poster: 4, wide: 3 };
  if (windowW > 571) return { poster: 3, wide: 2 };
  return { poster: 2, wide: 1 };
}
