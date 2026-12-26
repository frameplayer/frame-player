/** The row the search led to, marked for a moment on a page that was just opened and scrolled. */

/// As long as `.set-marked`'s animation in app.css.
const MARK_MS = 2400;

class Mark {
  /// A row's id (`sections.ts`), or null.
  id = $state<string | null>(null);
}

export const mark = new Mark();

let timer: ReturnType<typeof setTimeout> | undefined;

export function markRow(id: string) {
  clearTimeout(timer);
  mark.id = id;
  timer = setTimeout(() => (mark.id = null), MARK_MS);
}
