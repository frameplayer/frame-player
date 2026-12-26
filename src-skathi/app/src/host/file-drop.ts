// Files dropped from Finder or Explorer, as the page's `onDragDrop` hears of them, `position` in physical px
// relative to the page. Skathi delivers a native drop as DOM drag events: `preventDefault` on `dragover`
// accepts it, and `appFiles.getPathForFile` turns a dropped `File` or entry into its path. Nothing here
// imports Skathi, so the mapping is testable under node.

export type DragDropEvent =
  | { type: 'enter'; paths: string[]; position: { x: number; y: number } }
  | { type: 'over'; position: { x: number; y: number } }
  | { type: 'drop'; paths: string[]; position: { x: number; y: number } }
  | { type: 'leave' };

export type Emit = (event: DragDropEvent) => unknown;
export type PathOf = (fileOrEntry: object) => string | null;

interface Transfer {
  types: ArrayLike<string> | readonly string[];
  files: ArrayLike<File>;
  items?: ArrayLike<{ kind: string; webkitGetAsEntry?: () => unknown }>;
  dropEffect: string;
}

/**
 * The absolute paths of a drop, in its order. A directory arrives as a zero-length placeholder in `files`:
 * its path is asked of the placeholder, then of its entry. It goes to mpv as it is, which opens a folder as a
 * playlist. Files with no path (made by a script) are skipped.
 */
export function dropPaths(dt: Transfer, pathOf: PathOf): string[] {
  const out: string[] = [];
  const items = dt.items;
  for (let i = 0; i < dt.files.length; i++) {
    let p: string | null = null;
    try {
      p = pathOf(dt.files[i]);
    } catch {
      /* not a host file */
    }
    if (!p && items && items[i]?.kind === 'file') {
      try {
        const entry = items[i].webkitGetAsEntry?.();
        if (entry) p = pathOf(entry as object);
      } catch {
        /* no entry */
      }
    }
    if (p) out.push(p);
  }
  return out;
}

const hasFiles = (dt: Transfer | null | undefined): dt is Transfer =>
  !!dt && Array.from(dt.types as ArrayLike<string>).includes('Files');

/** An element that takes a drop itself, left to the browser behavior. */
function ownsDrop(t: EventTarget | null): boolean {
  const el = t as Element | null;
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
}

/**
 * Installs the bridge on `target` (the document); returns the function that removes it. Enter, over and leave
 * are watched in the capture phase, so a drag of files is accepted everywhere; the drop in the bubble phase,
 * so a component that handles one and calls `preventDefault` keeps it.
 *
 * Enter and leave fire for every element the pointer crosses: one `enter` is sent on the first, and one
 * `leave` when the count is back to zero.
 */
export function installFileDrop(
  target: EventTarget,
  emit: Emit,
  pathOf: PathOf,
  scale: () => number,
): () => void {
  let depth = 0;
  const position = (e: DragEvent) => {
    const k = scale() || 1;
    return { x: Math.round(e.clientX * k), y: Math.round(e.clientY * k) };
  };
  const onEnter = (e: Event) => {
    const d = e as DragEvent;
    if (!hasFiles(d.dataTransfer)) return;
    if (depth++ === 0) {
      // Skathi gives no paths before the drop.
      void emit({ type: 'enter', paths: [], position: position(d) });
    }
  };
  const onOver = (e: Event) => {
    const d = e as DragEvent;
    if (!hasFiles(d.dataTransfer) || ownsDrop(d.target)) return;
    d.preventDefault();
    d.dataTransfer.dropEffect = 'copy';
    void emit({ type: 'over', position: position(d) });
  };
  const onLeave = (e: Event) => {
    const d = e as DragEvent;
    if (!hasFiles(d.dataTransfer) || depth === 0) return;
    if (--depth === 0) void emit({ type: 'leave' });
  };
  // In the capture phase, so a component that stops the drop does not leave the count standing for the next
  // drag.
  let had = false;
  const onDropCapture = () => {
    had = depth > 0;
    depth = 0;
  };
  const onDrop = (e: Event) => {
    const d = e as DragEvent;
    if (!hasFiles(d.dataTransfer)) return;
    if (d.defaultPrevented || ownsDrop(d.target)) {
      if (had) void emit({ type: 'leave' });
      return;
    }
    d.preventDefault();
    void emit({ type: 'drop', paths: dropPaths(d.dataTransfer, pathOf), position: position(d) });
  };
  target.addEventListener('dragenter', onEnter, true);
  target.addEventListener('dragover', onOver, true);
  target.addEventListener('dragleave', onLeave, true);
  target.addEventListener('drop', onDropCapture, true);
  target.addEventListener('drop', onDrop, false);
  return () => {
    target.removeEventListener('dragenter', onEnter, true);
    target.removeEventListener('dragover', onOver, true);
    target.removeEventListener('dragleave', onLeave, true);
    target.removeEventListener('drop', onDropCapture, true);
    target.removeEventListener('drop', onDrop, false);
  };
}
