// The width of the gap the seekbar on a panel leaves at a chapter boundary: `--seek-gap` on the document,
// over the stylesheet's own (Overrides.svelte). FPUI_GLASS_CHAPTER_GAP=<CSS px>, for comparing widths, with
// or without `px`; anything that is not a width a gap can have leaves the stylesheet's.

/** Past it a boundary is a hole in the bar, not a cut. */
export const CHAPTER_GAP_MAX = 12;

/** FPUI_GLASS_CHAPTER_GAP as a CSS length, or '' for the stylesheet's own. */
export function chapterGapArg(env: string): string {
  const m = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(env.trim());
  if (!m) return '';
  const px = Number(m[1]);
  return px > 0 && px <= CHAPTER_GAP_MAX ? `${px}px` : '';
}
