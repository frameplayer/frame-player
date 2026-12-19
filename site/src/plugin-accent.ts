/*
  A listed plugin's own colour on its page: the tile takes it as the author gave it, and the Install
  button takes it dark enough for white words. Computed at build (views/Plugin.astro).

  The words are always white, so a light colour is brought down in OKLCH — its lightness only, the hue
  kept and the chroma no more than sRGB has there — and no further than white needs. A colour that has
  to fall by more than `MOST` is no longer the plugin's (a yellow is an olive by then), and the button
  is the player's own violet, as it is for a plugin with no colour.
*/

/** The player's own accent at rest (`--accent-rest`, src-skathi/app/src/app.css). */
const OWN = '#4d4ad7'
/** WCAG's contrast for a button's words. */
const LEGIBLE = 4.5
/** The most OKLCH lightness a colour may lose and still be the one the author chose. */
const MOST = 0.2

type Triple = [number, number, number]

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const encoded = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
const linearOf = (colour: string): Triple =>
  [1, 3, 5].map((i) => linear(parseInt(colour.slice(i, i + 2), 16) / 255)) as Triple

/** WCAG's contrast of two `#rrggbb`. */
export function contrast(a: string, b: string): number {
  const light = ([r, g, b]: Triple): number => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const [x, y] = [light(linearOf(a)), light(linearOf(b))]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** `#rrggbb` as OKLab: lightness, and the two axes that hue and chroma are read from. */
export function oklab(colour: string): Triple {
  const [r, g, b] = linearOf(colour)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function rgbOf([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** The greatest `x` of 0 to `max` that `holds`, which every smaller one does too. */
function greatest(max: number, holds: (x: number) => boolean): number {
  if (holds(max)) return max
  let [low, high] = [0, max]
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (holds(middle)) low = middle
    else high = middle
  }
  return low
}

/** The colour at another lightness: its hue, and as much of its chroma as sRGB has there. */
function at(colour: string, lightness: number): string {
  const [, a, b] = oklab(colour)
  const inside = (k: number): boolean => rgbOf([lightness, a * k, b * k]).every((c) => c > -0.0005 && c < 1.0005)
  const k = greatest(1, inside)
  const hex = (c: number): string => Math.round(encoded(Math.min(1, Math.max(0, c))) * 255).toString(16).padStart(2, '0')
  return `#${rgbOf([lightness, a * k, b * k]).map(hex).join('')}`
}

const legible = (colour: string): boolean => contrast(colour, '#ffffff') >= LEGIBLE

/** What the Install button is filled with, at rest, under the pointer and pressed. */
export function installFill(accent?: string): { rest: string; hover: string; active: string } {
  let rest = OWN
  if (accent && legible(accent)) rest = accent
  else if (accent) {
    const [from] = oklab(accent)
    const to = greatest(from, (l) => legible(at(accent, l)))
    if (from - to <= MOST) rest = at(accent, to)
  }
  // Darker at each step, so that the words are never harder to read than at rest.
  const [l] = oklab(rest)
  return { rest, hover: at(rest, l - 0.04), active: at(rest, l - 0.08) }
}

/** The tile's colour as a style, and nothing for a plugin without one. */
export const tileStyle = (accent?: string): string | undefined => (accent ? `--accent:${accent}` : undefined)

export function installStyle(accent?: string): string {
  const { rest, hover, active } = installFill(accent)
  return `--btn:${rest};--btn-fg:#ffffff;--btn-hover:${hover};--btn-active:${active}`
}
