/**
 * Where a file's closing credits begin: a chapter named as credits, or credits found by their song
 * or the picture (`skip-detect.svelte.ts`). The history's question: a viewer who stops in the
 * credits has watched the film, and gets no "continue watching" card.
 */

export interface CreditsChapter {
  time: number;
  credits: boolean;
}

/// The share of the file before which a credits chapter is an opening's: an "Ending" or "Credits"
/// chapter near the start is somebody's cold open.
const CLOSING_FROM = 0.5;

/// The earliest start of closing credits, or null when none are known. Found credits count
/// anywhere: that search looks only at the end of the file.
export function closingCreditsStart(
  chapters: readonly CreditsChapter[],
  duration: number,
  found: number | null,
): number | null {
  let start = found !== null && found > 0 ? found : null;
  if (duration > 0) {
    for (const chapter of chapters) {
      if (!chapter.credits || chapter.time < duration * CLOSING_FROM) continue;
      if (start === null || chapter.time < start) start = chapter.time;
    }
  }
  return start;
}
