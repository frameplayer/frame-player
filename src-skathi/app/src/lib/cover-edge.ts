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
/// How deep a border is measured, of the picture's side. One that goes on past this is a frame or a plain ground,
/// and is left alone.
const DEEP = 0.1;
/// The most pixels a side is read at: more than any card of ours has.
const SIZE = 1000;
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

/// The border of `cover`, or null for none, and for a picture that cannot be read. An `ImageBitmap` and not an
/// `<img>`: it is let go of at once, where an element keeps its picture decoded until it is collected.
export async function coverEdge(cover: Blob): Promise<CoverEdge | null> {
  let picture: ImageBitmap | null = null;
  try {
    picture = await createImageBitmap(cover);
    return readEdge(picture);
  } catch {
    return null;
  } finally {
    picture?.close();
  }
}

function readEdge(img: ImageBitmap): CoverEdge | null {
  const side = Math.min(img.width, img.height);
  if (side < 2) return null;
  // Drawn once: every `drawImage` costs as much as the whole picture (2 ms for a cover of 1000 px, measured), and
  // this is the page's own thread. Not smoothed: a line is a few pixels, and would be mixed with the picture.
  const size = Math.min(side, SIZE);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  // The square the card shows (`object-fit: cover`).
  ctx.drawImage(img, Math.floor((img.width - side) / 2), Math.floor((img.height - side) / 2), side, side, 0, 0, size, size);
  const pixels = ctx.getImageData(0, 0, size, size).data;
  const deep = Math.max(1, Math.round(size * DEEP));
  const last = size - 1;
  /// A side, its rows going inwards; `at` is the pixel `x` along it and `y` in.
  const read = (at: (x: number, y: number) => number): Side => {
    const to = new Uint8ClampedArray(ALONG * deep * 4);
    for (let y = 0; y < deep; y++) {
      for (let i = 0; i < ALONG; i++) {
        const from = at(Math.round((i * last) / (ALONG - 1)), y) * 4;
        for (let c = 0; c < 4; c++) to[(y * ALONG + i) * 4 + c] = pixels[from + c];
      }
    }
    return to;
  };
  const border = borderOf([
    read((x, y) => y * size + x),
    read((x, y) => (last - y) * size + x),
    read((x, y) => x * size + y),
    read((x, y) => x * size + last - y),
  ]);
  return border && border.depth < deep ? { color: border.color, line: border.depth / size } : null;
}
