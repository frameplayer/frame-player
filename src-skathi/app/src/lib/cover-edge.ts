/**
 * The border a cover brings with it. Many covers are drawn with a thin line round them, and the round corners
 * of the audio screen's card cut that line off at each corner. Such a cover stands a little inside its card,
 * on the line's own colour (`AudioScreen.svelte`), and the line goes round whole.
 *
 * How far inside is what the line lacks: its thickness is measured, and a border thick enough to clear the
 * corners by itself (a plain ground is one) is left as it is. A cover with no border fills its card.
 */

/// Places read along each side.
const ALONG = 64;
/// How deep a border is measured, of the picture's side: past this no card of ours has corners it would not clear.
const DEEP = 0.1;
/// How far a pixel's channel may be from the border's colour: what JPEG does to a flat line.
const NEAR = 20;
/// How many of a line's pixels have to be that near.
const MOST = 0.95;

export interface CoverEdge {
  color: string;
  /// The border's thickness on its thinnest side, of the picture's side (0.005: 5 px of a thousand).
  line: number;
}

/// One side of a picture from its edge inwards: rows of `ALONG` pixels (RGBA), the outermost first.
export type Side = Uint8ClampedArray;

/// The colour the four sides begin with and how many rows deep it goes on every one of them; null where their
/// outermost rows are not of one colour.
export function borderOf(sides: readonly Side[], along = ALONG): { color: string; depth: number } | null {
  const row = along * 4;
  // The middle value and not the mean: a few pixels of something else do not move it.
  const mid = [0, 1, 2].map((c) => {
    const all = sides.flatMap((side) => Array.from({ length: along }, (_, i) => side[i * 4 + c]));
    return all.sort((a, b) => a - b)[all.length >> 1];
  });
  const flat = (side: Side, y: number) => {
    let near = 0;
    for (let at = y * row; at < (y + 1) * row; at += 4) {
      // Seen through: what shows there is the card, not the picture.
      if (side[at + 3] >= 250 && mid.every((v, c) => Math.abs(side[at + c] - v) <= NEAR)) near++;
    }
    return near >= along * MOST;
  };
  const depth = Math.min(
    ...sides.map((side) => {
      let y = 0;
      while ((y + 1) * row <= side.length && flat(side, y)) y++;
      return y;
    }),
  );
  return depth > 0 ? { color: `rgb(${mid.join(', ')})`, depth } : null;
}

/// The border of the cover at `src`, or null for none, and for a picture that cannot be read.
export function coverEdge(src: string): Promise<CoverEdge | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        resolve(readEdge(img));
      } catch {
        resolve(null);
      }
    };
    img.src = src;
  });
}

function readEdge(img: HTMLImageElement): CoverEdge | null {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const side = Math.min(w, h);
  if (side < 2) return null;
  // The square the card shows (`object-fit: cover`). Its own pixels, never drawn smaller: a line is a few of
  // them in a thousand, and would be mixed with the picture.
  const left = Math.floor((w - side) / 2);
  const top = Math.floor((h - side) / 2);
  const deep = Math.max(1, Math.round(side * DEEP));
  const lying = document.createElement('canvas');
  lying.width = ALONG * 2;
  lying.height = deep;
  const standing = document.createElement('canvas');
  standing.width = deep;
  standing.height = ALONG * 2;
  const a = lying.getContext('2d');
  const b = standing.getContext('2d');
  if (!a || !b) return null;
  for (let i = 0; i < ALONG; i++) {
    const at = Math.round((i * (side - 1)) / (ALONG - 1));
    a.drawImage(img, left + at, top, 1, deep, i, 0, 1, deep);
    a.drawImage(img, left + at, top + side - deep, 1, deep, ALONG + i, 0, 1, deep);
    b.drawImage(img, left, top + at, deep, 1, 0, i, deep, 1);
    b.drawImage(img, left + side - deep, top + at, deep, 1, 0, ALONG + i, deep, 1);
  }
  const across = a.getImageData(0, 0, ALONG * 2, deep).data;
  const down = b.getImageData(0, 0, deep, ALONG * 2).data;
  // Each side turned so that its rows go inwards.
  const turned = (from: Uint8ClampedArray, index: (i: number, y: number) => number): Side => {
    const to = new Uint8ClampedArray(ALONG * deep * 4);
    for (let y = 0; y < deep; y++) {
      for (let i = 0; i < ALONG; i++) {
        const at = index(i, y) * 4;
        to.set(from.subarray(at, at + 4), (y * ALONG + i) * 4);
      }
    }
    return to;
  };
  const border = borderOf([
    turned(across, (i, y) => y * ALONG * 2 + i),
    turned(across, (i, y) => (deep - 1 - y) * ALONG * 2 + ALONG + i),
    turned(down, (i, y) => i * deep + y),
    turned(down, (i, y) => (ALONG + i) * deep + deep - 1 - y),
  ]);
  return border && { color: border.color, line: border.depth / side };
}
