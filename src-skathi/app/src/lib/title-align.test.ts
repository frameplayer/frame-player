import { beforeEach, expect, it, vi } from 'vitest';
import { parseTitleAlign, setTitleAlign, titleAlign } from './title-align.svelte';

beforeEach(() => void vi.stubGlobal('window', { dispatchEvent: vi.fn() }));

it('is in the center until the viewer says otherwise, whatever is stored', () => {
  expect(titleAlign.side).toBe('center');
  for (const raw of [null, '', 'right', '{"v":1}']) expect(parseTitleAlign(raw)).toBe('center');
  expect(parseTitleAlign('left')).toBe('left');
});

it('is kept', () => {
  setTitleAlign('left');
  expect(titleAlign.side).toBe('left');
  expect(localStorage.getItem('frameplayer.titleAlign')).toBe('left');
  setTitleAlign('center');
});
