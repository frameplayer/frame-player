import type { Attachment } from 'svelte/attachments';

/// A text field has a menu of its own (`FieldMenu.svelte`), so the player's must never open over
/// one. It takes the event first; this is for the fields it leaves (a disabled one, a slider).
export function inTextField(e: Event): boolean {
  const target = e.target as HTMLElement | null;
  return !!target?.closest('input, textarea, [contenteditable="true"]');
}

/// The system's copy chord pressed over selected text is the engine's copy, not the player's key
/// bound to the same chord: the caller lets the event go without `preventDefault`. Read by the
/// text, not by `isCollapsed`, which a selection object may lack.
export function copiesSelection(chord: string, mac: boolean, sel: { toString(): string } | null | undefined): boolean {
  return chord === (mac ? 'meta+KeyC' : 'ctrl+KeyC') && !!sel && sel.toString() !== '';
}

/// The texts a viewer may select carry `data-selectable` beside their `user-select: text`: Skathi's
/// `getComputedStyle` does not report `user-select`. Text fields select by themselves.
export const SELECTABLE = '[data-selectable], input, textarea, [contenteditable="true"]';

/// A press on something that cannot be selected lets the selection go: the engine leaves it in
/// place, and it would keep taking the copy chord from the player's key (`copiesSelection`). On
/// selectable text the press is the engine's, or a Shift+click would start a new selection. The
/// selection's own extent is not the test: Ctrl+A ranges over the whole page.
type Press = { closest?(selector: string): unknown } | null | undefined;
type Sel = { toString(): string; removeAllRanges(): void };
export function dropStraySelection(target: unknown, sel: Sel | null | undefined) {
  if (!sel || sel.toString() === '') return;
  const el = target as Press;
  if (typeof el?.closest === 'function' && el.closest(SELECTABLE)) return;
  try {
    sel.removeAllRanges();
  } catch {
    // An engine without ranges keeps the selection.
  }
}

/// Dialog backdrops swallow the context menu so the player's does not open behind them, but not
/// over a text field.
export function blockContextMenu(e: MouseEvent) {
  if (inTextField(e)) return;
  e.preventDefault();
  e.stopPropagation();
}

/**
 * Follow a slider drag from its `pointerdown` to its release, wherever the pointer goes. A release
 * outside the surface produces a `click` there, which the video or a backdrop reads as "dismiss",
 * so it is swallowed; and the input is blurred, for a focused one is a text field to the hotkeys
 * (`inTextField`).
 */
export function holdSlider(e: PointerEvent, onEnd: () => void) {
  const input = e.currentTarget as HTMLInputElement;
  const surface = input.closest('[role="menu"], [role="dialog"]');
  const end = (up: PointerEvent) => {
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    onEnd();
    input.blur();
    if (surface && !surface.contains(up.target as Node)) {
      const swallow = (c: Event) => c.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      // The click, when there is one, is dispatched in the same task as the release; anything later
      // is a click of its own.
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    }
  };
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
}

/// Skathi moves the focus and leaves the scrolling box where it was.
export function keepFocusInView(e: FocusEvent) {
  if (e.target !== e.currentTarget) (e.target as HTMLElement).scrollIntoView({ block: 'nearest' });
}

/// A `ResizeObserver` entry's border box, the size `offsetWidth` gives, read from the entry so the
/// callback does not lay the page out again (`deferWhileResizing` in chrome.svelte.ts).
/// `contentRect` is for an engine without `borderBoxSize`.
export function observedSize(e: ResizeObserverEntry): { width: number; height: number } {
  const box = e.borderBoxSize?.[0];
  return box ? { width: box.inlineSize, height: box.blockSize } : { width: e.contentRect.width, height: e.contentRect.height };
}

/// `bind:offsetHeight` without its read: Svelte's binding asks the element at every report of its
/// observer, which lays the page out again at every step of a window resize. Rounded, as
/// `offsetHeight` is.
export function borderHeight(set: (px: number) => void): Attachment<HTMLElement> {
  return (el) => {
    set(el.offsetHeight);
    const observer = new ResizeObserver((entries) => set(Math.round(observedSize(entries[entries.length - 1]).height)));
    observer.observe(el);
    return () => observer.disconnect();
  };
}

/// `bind:clientWidth` without its read, the same way, for a box without a border.
export function borderWidth(set: (px: number) => void): Attachment<HTMLElement> {
  return (el) => {
    set(el.offsetWidth);
    const observer = new ResizeObserver((entries) => set(Math.round(observedSize(entries[entries.length - 1]).width)));
    observer.observe(el);
    return () => observer.disconnect();
  };
}

/// What Skathi paints in a system window of its own while it stays in this page's tree: the
/// settings' window (`SettingsHost`) and a level of the context menu (`PopupContextMenu`).
export const OWN_WINDOW_ROOTS = '.sk-window-root, .popmenu';

/// The event happened in one of those windows and not in the player's: they share one document, so
/// it reaches `<main>`'s handlers in that window's own coordinates.
export function inOwnWindow(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest === 'function' && el.closest(OWN_WINDOW_ROOTS) != null;
}
