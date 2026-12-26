/** A text field edited from its menu (field-edit.ts), against a field that behaves as Skathi's. */
import { beforeAll, expect, it, vi } from 'vitest';
import { cleanText, clearField, editField, fitText, selectionOf, textFieldAt, undoKey, type TextField } from './field-edit';

beforeAll(() => {
  vi.stubGlobal('InputEvent', class { constructor(readonly type: string, readonly init: object) {} });
});

function field(value: string, over: { type?: string; tag?: string; maxLength?: number; readOnly?: boolean; onInput?: (el: TextField) => void } = {}) {
  let text = value;
  const el = {
    tagName: over.tag ?? 'INPUT', type: over.type ?? 'text', maxLength: over.maxLength ?? -1, readOnly: over.readOnly ?? false, disabled: false,
    selectionStart: over.type === 'number' ? null : 0, selectionEnd: over.type === 'number' ? null : 0,
    get value() { return text; },
    set value(next: string) { text = next; el.selectionStart &&= next.length; el.selectionEnd &&= next.length; },
    setSelectionRange(a: number, b: number) { el.selectionStart = a; el.selectionEnd = b; },
    getAttribute: () => over.type ?? null,
    closest: () => el,
    focus: vi.fn(),
    dispatchEvent: vi.fn(() => over.onInput?.(el as unknown as TextField)),
  };
  return el as unknown as TextField & { dispatchEvent: ReturnType<typeof vi.fn> };
}
const key = (k: string, over: Partial<KeyboardEvent> = {}) =>
  ({ key: k, code: 'KeyZ', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...over }) as KeyboardEvent;

it('puts the text in the place of the selection and tells it as typing', () => {
  const el = field('one two');
  expect(editField(el, 'three', { start: 4, end: 7 }, 'insertFromPaste')).toBe(true);
  expect(el.value).toBe('one three');
  expect(selectionOf(el)).toEqual({ start: 9, end: 9 });
  expect(el.dispatchEvent).toHaveBeenCalledOnce();
  expect(el.dispatchEvent.mock.calls[0][0]).toMatchObject({ type: 'input', init: { bubbles: true, inputType: 'insertFromPaste' } });
});

it('undoes and does it again, also with a Cyrillic layout, and leaves the rest to the field', () => {
  const el = field('one');
  editField(el, 'two', { start: 0, end: 3 }, 'insertFromPaste');
  expect(undoKey(el, key('z', { metaKey: false }), true)).toBe(false);
  expect(undoKey(el, key('я'), true)).toBe(true);
  expect(el.value).toBe('one');
  expect(selectionOf(el)).toEqual({ start: 0, end: 3 });
  expect(undoKey(el, key('z'), true)).toBe(false);
  expect(undoKey(el, key('z', { shiftKey: true }), true)).toBe(true);
  expect(el.value).toBe('two');
  // Typed on: the field's own undo first.
  el.value = 'two!';
  expect(undoKey(el, key('z'), true)).toBe(false);
  el.value = 'two';
  expect(undoKey(el, key('z', { metaKey: false, ctrlKey: true }), false)).toBe(true);
  expect(undoKey(el, key('y', { metaKey: false, ctrlKey: true, code: 'KeyY' }), false)).toBe(true);
  expect(el.value).toBe('two');
});

it('undoes an edit the field rewrote', () => {
  const el = field('', { onInput: (f) => { if (f.value === 'ab-c') f.value = 'ABC'; } });
  editField(el, 'ab-c', { start: 0, end: 0 }, 'insertFromPaste');
  expect(el.value).toBe('ABC');
  expect(undoKey(el, key('z'), true)).toBe(true);
  expect(el.value).toBe('');
});

it('holds the field to what it takes', () => {
  const short = field('ab', { maxLength: 4 });
  editField(short, 'c😀d', { start: 2, end: 2 }, 'insertFromPaste');
  expect(short.value).toBe('abc');
  expect(editField(field('a', { readOnly: true }), 'b', { start: 0, end: 1 }, 'insertFromPaste')).toBe(false);
  const n = field('12', { type: 'number' });
  expect(editField(n, 'film', selectionOf(n), 'insertFromPaste')).toBe(false);
  expect(editField(n, ' 34\n', selectionOf(n), 'insertFromPaste')).toBe(true);
  expect(n.value).toBe('34');
  expect(fitText('😀😀', 3)).toBe('😀');
  expect(cleanText('a\r\nb\tc\0', false)).toBe('a bc');
  expect(cleanText('a\r\nb\tc\0', true)).toBe('a\nb\tc');
});

it('clears with the keyboard left in the field, and the clearing can be undone', () => {
  const el = field('link');
  clearField(el);
  expect(el.value).toBe('');
  expect(el.focus).toHaveBeenCalled();
  expect(undoKey(el, key('z'), true)).toBe(true);
  expect(el.value).toBe('link');
});

it('knows a text field from a slider', () => {
  expect(textFieldAt(field(''))).not.toBeNull();
  expect(textFieldAt(field('', { type: 'password' }))).not.toBeNull();
  expect(textFieldAt(field('', { type: 'range' }))).toBeNull();
  expect(textFieldAt(field('', { tag: 'TEXTAREA' }))).not.toBeNull();
});
