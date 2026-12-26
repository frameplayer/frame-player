/**
 * Whether a line of text is ideographic: its first letter Han, kana or Hangul. An ideograph hangs
 * below the alphabetic baseline, so the seek preview stands such a chapter title on the time's
 * middle (SeekBar.svelte). Digits, spaces and punctuation before the first letter decide nothing.
 * Ranges rather than `\p{Script=…}`: nothing here depends on the engine's Unicode tables.
 */

/** Han (with its radicals and iteration marks), kana, bopomofo and Hangul. */
const IDEO: readonly (readonly [number, number])[] = [
  [0x2e80, 0x2fdf],
  [0x3005, 0x3007],
  [0x3021, 0x3029],
  [0x3038, 0x303b],
  [0x3040, 0x30ff],
  [0x3100, 0x318f],
  [0x31a0, 0x31ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xff66, 0xff9f],
  [0x20000, 0x3ffff],
];

/** What decides nothing: below the letters of Latin-1, general punctuation, CJK punctuation, full-width forms. */
const NEUTRAL: readonly (readonly [number, number])[] = [
  [0x0000, 0x0040],
  [0x005b, 0x0060],
  [0x007b, 0x00bf],
  [0x00d7, 0x00d7],
  [0x00f7, 0x00f7],
  [0x2000, 0x2bff],
  [0x3000, 0x303f],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

const within = (c: number, ranges: readonly (readonly [number, number])[]) => ranges.some(([a, b]) => c >= a && c <= b);

export function isIdeographic(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (within(c, IDEO)) return true;
    if (!within(c, NEUTRAL)) return false;
  }
  return false;
}
