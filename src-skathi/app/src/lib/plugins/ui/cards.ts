/**
 * Where cards stand, as arithmetic: how many go across, how large they are, and which of them are in view.
 * Nothing is measured but the width of the place and how far it is scrolled, so a list of ten thousand
 * draws the few dozen that are seen, and the length of the page is right from the first frame.
 *
 * Pure. Sizes are CSS pixels and whole: a card's width goes to its caption as a number (KNOWN-ISSUES 60).
 */
import { SHAPES } from './schema';

export type Shape = (typeof SHAPES)[number];

/// Between cards across, as on the home screen; and down, a caption between two rows of pictures.
export const GAP = 16;
export const ROW_GAP = 18;
/// Under a picture: the progress line with its gaps (6 + 5 + 2, as the home's `StillBar`), the title's
/// line, the second line.
export const CAPTION = 6 + 5 + 2 + 20 + 17;

const RATIO: Record<Shape, number> = { poster: 2 / 3, wide: 16 / 9, square: 1 };
/// What a card would be given all the room.
const IN_GRID: Record<Shape, number> = { poster: 150, wide: 228, square: 150 };
const IN_SHELF: Record<Shape, number> = { poster: 132, wide: 228, square: 140 };

export const asShape = (raw: unknown, otherwise: Shape): Shape => (SHAPES.includes(raw as Shape) ? (raw as Shape) : otherwise);

export interface Cells {
  columns: number;
  /// A card, and its picture.
  width: number;
  height: number;
  picture: { width: number; height: number };
  /// From one card to the next.
  stepX: number;
  stepY: number;
}

function card(width: number, shape: Shape): Pick<Cells, 'width' | 'height' | 'picture'> {
  const picture = { width, height: Math.round(width / RATIO[shape]) };
  return { width, height: picture.height + CAPTION, picture };
}

/** Cards in as many columns as fit, two at the least, filling the width. */
export function gridCells(room: number, shape: Shape): Cells {
  const columns = Math.max(2, Math.floor((room + GAP) / (IN_GRID[shape] + GAP)));
  const one = card(Math.max(40, Math.floor((room - GAP * (columns - 1)) / columns)), shape);
  return { columns, ...one, stepX: one.width + GAP, stepY: one.height + ROW_GAP };
}

export function shelfCells(shape: Shape): Cells {
  const one = card(IN_SHELF[shape], shape);
  return { columns: 1, ...one, stepX: one.width + GAP, stepY: one.height };
}

/// A large row's picture: a poster as large as the catalog's on a title's page (`.cat-poster-big`, 116 wide), the
/// other shapes as tall as they stand well beside its words. A row is 190 high, about three and a half in a sheet;
/// at 80 by 120 the poster was small beside the words.
const LARGE: Record<Shape, { width: number; height: number }> = {
  poster: { width: 116, height: 174 },
  wide: { width: 160, height: 90 },
  square: { width: 96, height: 96 },
};

/** A row: the picture 72 high at its left, 8 around it; `large` (`size="l"`), the picture of `LARGE`. */
export function listCells(room: number, shape: Shape, large = false): Cells {
  const picture = large ? LARGE[shape] : { width: Math.round(72 * RATIO[shape]), height: 72 };
  // A large row's words (title 22, marks 2+18, subtitle 19, two lines of text 6+40) need 107: a picture lower
  // than that (wide 90, square 96) would squeeze them out of the row.
  const height = Math.max(picture.height, large ? 112 : 72) + 16;
  return { columns: 1, width: Math.max(0, Math.floor(room)), height, picture, stepX: room, stepY: height + 4 };
}

/** The length of `count` cards down. */
export function lengthOf(cells: Cells, count: number): number {
  const rows = Math.ceil(count / cells.columns);
  return rows ? (rows - 1) * cells.stepY + cells.height : 0;
}

/**
 * Which cards to draw: `[from, to)`. `seen` is the stretch in view, counted from the first card's edge, and
 * may lie before or after the cards altogether. `over`: lines drawn ahead on each side.
 */
export function inView(step: number, size: number, perLine: number, count: number, seen: { from: number; to: number }, over: number): [number, number] {
  if (count <= 0 || seen.to <= seen.from) return [0, 0];
  const lines = Math.ceil(count / perLine);
  const first = Math.max(0, Math.floor((seen.from - size) / step) + 1 - over);
  const last = Math.min(lines - 1, Math.ceil(seen.to / step) - 1 + over);
  if (last < first) return [0, 0];
  return [first * perLine, Math.min(count, (last + 1) * perLine)];
}

/**
 * The cards drawn, each the very object it was for as long as it is drawn in the same place. An `{#each}` given a new
 * object writes all of the card's properties again, and Skathi restyles a button for any `disabled` written, the same
 * or not: every line that came into view restyled the whole grid, 6 ms of a frame's 8.3 at 120 Hz (M3 Max).
 */
export class Drawn<T> {
  #now = new Map<T, { card: T; i: number }>();

  of(shown: readonly { card: T; i: number }[]): { card: T; i: number }[] {
    const next = shown.map((s) => {
      const had = this.#now.get(s.card);
      return had?.i === s.i ? had : s;
    });
    this.#now = new Map(next.map((s) => [s.card, s]));
    return next;
  }
}

/**
 * Whether the viewer is near the last card: the lines drawn (`to`, one beyond the view) reach the last two. A list
 * with nothing drawn is away from the view, and its end is near to nobody, however short it is.
 */
export function nearEnd(to: number, count: number, columns: number): boolean {
  return to > 0 && to >= count - 2 * columns;
}

/** Pages of one length that are answered: a plugin that reads more of them without a card to show has asked enough. */
const PAGES = 1000;

/**
 * When a list says that the viewer is near its end (`onend`): once for each length, and, where the plugin names
 * the page it has read (`page`), once for each page of one length as well. A page that added no card asks for the next
 * one so, and nothing asks twice for the same: not a page that comes again, nor one taken away.
 */
export class EndCalls {
  #length = -1;
  readonly #pages = new Set<string>();

  due(near: boolean, length: number, page: string | undefined): boolean {
    if (!near || length === 0) return false;
    if (length !== this.#length) {
      this.#length = length;
      this.#pages.clear();
    } else if (page === undefined || this.#pages.has(page)) return false;
    if (page === undefined) return true;
    if (this.#pages.size >= PAGES) return false;
    this.#pages.add(page);
    return true;
  }
}

/** Where a key leads in a grid, or `null`: the key is not one of these, or there is nothing that way. */
export function gridStep(key: string, at: number, count: number, columns: number): number | null {
  let to: number;
  if (key === 'Home') to = 0;
  else if (key === 'End') to = count - 1;
  else if (key === 'ArrowLeft' && columns > 1) to = at - 1;
  else if (key === 'ArrowRight' && columns > 1) to = at + 1;
  else if (key === 'ArrowUp') to = at - columns;
  else if (key === 'ArrowDown') to = at + columns < count ? at + columns : Math.floor(at / columns) < Math.floor((count - 1) / columns) ? count - 1 : at;
  else return null;
  return to >= 0 && to < count && to !== at ? to : null;
}

/** Which card a key leads to: the one that way, over those that are switched off. */
export function cardStep(key: string, at: number, count: number, columns: number, usable: (i: number) => boolean): number | null {
  let to = gridStep(key, at, count, columns);
  const on = key === 'Home' ? 'ArrowRight' : key === 'End' ? 'ArrowLeft' : key;
  // From an end the way is along the cards, however many stand in a line.
  while (to !== null && to !== at && !usable(to)) to = gridStep(on, to, count, on === key ? columns : Infinity);
  return to === at ? null : to;
}

/** Which of the cards drawn the Tab key comes to: the last one that had the keyboard, else the first that can; -1 for none. */
export function entryOf(drawn: readonly number[], last: number, usable: (i: number) => boolean): number {
  if (drawn.includes(last) && usable(last)) return last;
  return drawn.find(usable) ?? -1;
}
