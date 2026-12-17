/**
 * The audio screen's ground in numbers: the cover's blur over the player's dark, for the host, which draws it
 * where the page is not (a fullscreen change, bridge.svelte.ts).
 */

/// The size `Blurred.svelte` bakes a picture at.
export const WASH_W = 48;
export const WASH_H = 27;

/// How much of the blur the audio screen shows over its base: dark enough that the quietest text reads over a
/// white cover.
export const WASH_OPACITY = 0.3;

const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');

/// `pixels` (RGBA, opaque) over `base` (`#rrggbb`) as the page composites them: every pixel as `rrggbb` one after
/// another, and their mean as a colour. No pixels: the base alone.
export function washOver(base: string, pixels: Uint8ClampedArray | null): { mean: string; pixels: string } {
  const count = pixels ? pixels.length >> 2 : 0;
  if (!pixels || count === 0) return { mean: base, pixels: '' };
  const under = [1, 3, 5].map((i) => parseInt(base.slice(i, i + 2), 16));
  const sum = [0, 0, 0];
  let out = '';
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) {
      const v = under[c] + (pixels[i * 4 + c] - under[c]) * WASH_OPACITY;
      sum[c] += v;
      out += hex(v);
    }
  }
  return { mean: `#${sum.map((v) => hex(v / count)).join('')}`, pixels: out };
}
