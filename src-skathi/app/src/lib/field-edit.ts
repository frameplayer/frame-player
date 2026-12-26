/**
 * Editing a text field for the viewer who has only the mouse (`FieldMenu.svelte`, a field's own clear button): the
 * text is changed as typing changes it, so whatever listens to the field hears one `input`, and it can be undone.
 *
 * Skathi's fields answer the editing chords themselves and offer the page no way to ask for the same (no
 * `execCommand`), and a value written by script empties the field's own history. So an edit made here keeps its
 * undo here (`undoKey`), one step before the native ones: what was typed before such an edit is not undone further.
 */

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/// The `<input>` types that hold text. The rest are sliders, checkboxes and files.
const TEXT_TYPES = ['', 'text', 'search', 'number', 'password', 'url', 'tel', 'email'];

/** The text field an event was over, or null. A disabled one is none. */
export function textFieldAt(target: EventTarget | null): TextField | null {
  const el = (target as Element | null)?.closest?.('input, textarea') as TextField | null | undefined;
  if (!el || el.disabled) return null;
  return el.tagName === 'TEXTAREA' || TEXT_TYPES.includes((el.getAttribute('type') ?? '').toLowerCase()) ? el : null;
}

/** What it holds is not to be read off it: never copied, never cut. */
export const isSecret = (el: TextField) => el.type === 'password';

/** What is selected. A number field does not say, so there it is the whole of it. */
export function selectionOf(el: TextField): { start: number; end: number } {
  const { selectionStart: start, selectionEnd: end } = el;
  return start === null || end === null ? { start: 0, end: el.value.length } : { start, end };
}

/** The text as the field takes it from a paste: Skathi's own rules, line breaks and control characters. */
export function cleanText(text: string, multiline: boolean): string {
  const lines = text.replace(/\r\n?/g, '\n');
  return multiline ? lines.replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '') : lines.replace(/\n/g, ' ').replace(/[\0-\x1f\x7f-\x9f]/g, '');
}

/** The beginning of `text` that fits in `room` units, never half of a character. */
export function fitText(text: string, room: number): string {
  if (text.length <= room) return text;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > room) break;
    out += ch;
  }
  return out;
}

interface Step {
  before: string;
  after: string;
  /// What was selected before it, and where the caret stood after.
  start: number;
  end: number;
  caret: number;
}
const history = new WeakMap<TextField, { undo: Step[]; redo: Step[] }>();

function write(el: TextField, value: string, start: number, end: number, inputType: string, data: string | null = null) {
  el.value = value;
  if (el.selectionStart !== null) el.setSelectionRange(start, end);
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data }));
}

/**
 * Puts `text` in the place of what stands from `start` to `end`, as typed. False when nothing changed: the field is
 * read only, is full, or takes numbers and this is none.
 */
export function editField(
  el: TextField,
  text: string,
  { start, end }: { start: number; end: number },
  inputType: 'insertFromPaste' | 'deleteByCut' | 'deleteContent',
): boolean {
  if (el.readOnly) return false;
  const before = el.value;
  let put = cleanText(text, el.tagName === 'TEXTAREA');
  if (el.type === 'number') put = put.trim();
  if (el.maxLength >= 0) put = fitText(put, Math.max(0, el.maxLength - (before.length - (end - start))));
  const next = before.slice(0, start) + put + before.slice(end);
  if (next === before || (el.type === 'number' && !Number.isFinite(Number(next)))) return false;
  const caret = start + put.length;
  write(el, next, caret, caret, inputType, put || null);
  const kept = history.get(el) ?? { undo: [], redo: [] };
  history.set(el, kept);
  // What the field made of it: a room's code rewrites what it is given.
  kept.undo.push({ before, after: el.value, start, end, caret });
  kept.redo = [];
  return true;
}

/** Empties the field and leaves the keyboard in it. */
export function clearField(el: TextField | undefined) {
  if (!el) return;
  editField(el, '', { start: 0, end: el.value.length }, 'deleteContent');
  el.focus({ preventScroll: true });
}

/**
 * Undo and redo of the edits made here. True when the key was one of them and is spent. Anywhere but right at such an
 * edit the field does not hold what the edit left, and the key is the field's own.
 */
export function undoKey(el: TextField, e: KeyboardEvent, mac: boolean): boolean {
  const kept = history.get(el);
  if (!kept || e.altKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return false;
  // The letter where the layout has one, the key's place where it has not (Cyrillic).
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, '').toLowerCase();
  const redo = (letter === 'z' && e.shiftKey) || (letter === 'y' && !mac && !e.shiftKey);
  if (!redo && (letter !== 'z' || e.shiftKey)) return false;
  const from = redo ? kept.redo : kept.undo;
  const step = from.at(-1);
  if (!step || el.readOnly || el.value !== (redo ? step.before : step.after)) return false;
  from.pop();
  (redo ? kept.undo : kept.redo).push(step);
  if (redo) write(el, step.after, step.caret, step.caret, 'historyRedo');
  else write(el, step.before, step.start, step.end, 'historyUndo');
  return true;
}

/** What a field offers beside pasting: "Paste and open". */
export interface PasteOffer {
  label: string;
  /// Not now.
  off: boolean;
  run: () => void;
}
const offers = new WeakMap<TextField, () => PasteOffer>();

/** An attachment: the field's menu has a row that puts the clipboard in the place of all it holds and then `run`s. */
export const pasteAnd = (offer: () => PasteOffer) => (el: TextField) => {
  offers.set(el, offer);
  return () => void offers.delete(el);
};
export const pasteOffer = (el: TextField) => offers.get(el)?.() ?? null;
