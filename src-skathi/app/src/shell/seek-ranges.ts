// How the seekbar on a panel draws what a torrent has on disk: `data-seek-ranges` on the document, which
// Overrides.svelte's rules read. FPUI_GLASS_SEEK_RANGES sets it for a run.

export const SEEK_RANGES = ['fill', 'fill-always', 'edge', 'line'] as const;
export type SeekRanges = (typeof SEEK_RANGES)[number];

/** Unset or anything else is `fill`. */
export function seekRangesArg(env: string): SeekRanges {
  return (SEEK_RANGES as readonly string[]).includes(env) ? (env as SeekRanges) : 'fill';
}
