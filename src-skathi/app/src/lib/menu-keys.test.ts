import { describe, expect, it } from 'vitest';
import { givesBack, menuKey } from './menu-keys';

describe('a key in a card’s menu', () => {
  it('closes it at Escape and Tab, which nothing under it hears', () => {
    expect(menuKey('Escape', 3, 0)).toBe('close');
    expect(menuKey('Escape', 3, -1)).toBe('close');
    expect(menuKey('Tab', 3, 1)).toBe('close');
  });

  it('goes round the rows with the arrows, from the first or the last when none has the keyboard', () => {
    expect(menuKey('ArrowDown', 3, -1)).toEqual({ focus: 0 });
    expect(menuKey('ArrowUp', 3, -1)).toEqual({ focus: 2 });
    expect(menuKey('ArrowDown', 3, 2)).toEqual({ focus: 0 });
    expect(menuKey('ArrowUp', 3, 0)).toEqual({ focus: 2 });
    expect(menuKey('Home', 3, 2)).toEqual({ focus: 0 });
    expect(menuKey('End', 3, 0)).toEqual({ focus: 2 });
  });

  it('leaves Enter and Space to the row, and keeps every other key from the player', () => {
    expect(menuKey('Enter', 3, 1)).toBe('row');
    expect(menuKey(' ', 3, 1)).toBe('row');
    // No row has it: the press is not the card's either, which may still have the keyboard.
    expect(menuKey('Enter', 3, -1)).toBe('drop');
    expect(menuKey(' ', 3, -1)).toBe('drop');
    for (const key of ['k', 'F10', 'ContextMenu', 'ArrowLeft']) expect(menuKey(key, 3, 1)).toBe('hold');
  });
});

describe('the keyboard after a card’s menu', () => {
  const page = { body: { isConnected: true }, documentElement: {} };
  const row = {};
  const menu = { contains: (node: unknown) => node === row };
  const card = { isConnected: true };

  it('goes back to the card when the menu leaves it nowhere: on the page, on a row that went, or on none', () => {
    expect(givesBack(card, row, page, menu)).toBe(true);
    expect(givesBack(card, page.body, page, menu)).toBe(true);
    expect(givesBack(card, page.documentElement, page, menu)).toBe(true);
    expect(givesBack(card, null, page, menu)).toBe(true);
  });

  it('stays where the viewer put it meanwhile, and goes nowhere once the card is gone', () => {
    expect(givesBack(card, {}, page, menu)).toBe(false);
    expect(givesBack({ isConnected: false }, row, page, menu)).toBe(false);
    expect(givesBack(null, row, page, menu)).toBe(false);
  });
});
