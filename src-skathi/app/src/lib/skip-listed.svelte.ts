/**
 * The opening, recap and credits that people marked for the file playing, out of the open databases on
 * this machine (`skip-databases.svelte.ts` finds them, `src/skip_times.rs` keeps the copies).
 *
 * The last word and never the first: a file's chapters, a service's marks and the player's own search
 * (`skip-detect.svelte.ts`) are all of *this* file, and a mark here was made on somebody else's. So the
 * skip button asks here only where those have nothing, and which of the two bases made a mark goes with
 * it (`by`): only one of them may ever be taken by itself (`waitFor`, skip-rules.ts).
 *
 * State alone, in a module of its own: the button reads it, and what finds it needs the covers and the
 * history, which read the button's own searches.
 */

import type { ListedBy } from './skip-rules';

export interface ListedSpan {
  start: number;
  end: number;
  by: ListedBy;
  /// As `FoundSpan.late`: where playback was when the marks came, when that was already inside.
  late?: number;
}

export type ListedSegment = 'intro' | 'recap' | 'credits';

export interface ListedMarks {
  intro: ListedSpan | null;
  recap: ListedSpan | null;
  credits: ListedSpan | null;
}

class Listed {
  /// What was found, and the source it was found for, as mpv holds it.
  marks = $state.raw<(ListedMarks & { path: string }) | null>(null);
}

const listed = new Listed();

export function setListed(path: string, marks: ListedMarks | null, pos = 0): void {
  if (!marks || !(marks.intro || marks.recap || marks.credits)) {
    listed.marks = null;
    return;
  }
  const old = listed.marks?.path === path ? listed.marks : null;
  // The same mark found again keeps its moment, or each lookup would show the offer anew.
  const at = (segment: ListedSegment): ListedSpan | null => {
    const span = marks[segment];
    if (!span) return null;
    const before = old?.[segment];
    if (before && before.start === span.start && before.end === span.end && before.by === span.by) return before;
    return { start: span.start, end: span.end, by: span.by, ...(pos > span.start && pos < span.end ? { late: pos } : {}) };
  };
  listed.marks = { path, intro: at('intro'), recap: at('recap'), credits: at('credits') };
}

/** What people marked for this source, if it is the one that was looked up. */
export function listedOf(path: string | null, segment: ListedSegment): ListedSpan | null {
  const marks = listed.marks;
  return marks && path && marks.path === path ? marks[segment] : null;
}
