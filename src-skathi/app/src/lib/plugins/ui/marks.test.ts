import { expect, it } from 'vitest';
import { inkOf, pressable, seenOf, yellowStar } from './marks';

it('a tone is a colour of the theme, and no tone or `normal` is what the mark stands among', () => {
  expect(inkOf('ok', 'inherit')).toBe('var(--ok)');
  expect(inkOf('muted', 'inherit')).toBe('var(--fg3)');
  expect([inkOf(undefined, 'inherit'), inkOf('normal', '#d6d6de')]).toEqual(['inherit', '#d6d6de']);
});

it('a star is yellow only where the plugin gave no tone', () => {
  expect(yellowStar({ text: '7.7', icon: 'star' })).toBe(true);
  expect(yellowStar({ text: '7.7', icon: 'star', tone: 'ok' })).toBe(false);
  expect(yellowStar({ text: '7.7', icon: 'star', tone: 'normal' })).toBe(false);
  expect(yellowStar({ text: '7.7', icon: 'heart' })).toBe(false);
  expect(yellowStar({ text: '7.7' })).toBe(false);
});

it('a picture has a line or a tick, and neither for a title nobody began', () => {
  expect(seenOf(0.4, undefined)).toEqual({ tick: false, line: 40 });
  expect(seenOf(0.001, false)).toEqual({ tick: false, line: 2 });
  expect(seenOf(0.4, true)).toEqual({ tick: true, line: null });
  expect(seenOf(0, false)).toEqual({ tick: false, line: null });
  expect(seenOf(undefined, undefined)).toEqual({ tick: false, line: null });
});

it('an action that is busy or switched off is not sent', () => {
  const a = { id: 'a', label: 'A', icon: 'plus' } as const;
  expect([pressable(a), pressable({ ...a, on: true }), pressable({ ...a, busy: true }), pressable({ ...a, disabled: true })]).toEqual([true, true, false, false]);
});
