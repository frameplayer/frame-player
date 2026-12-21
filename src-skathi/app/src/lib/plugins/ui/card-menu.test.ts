import { describe, expect, it } from 'vitest';
import { KEY_INSET, menuAsked, menuOf, menuPoint, offerOf, type Offering } from './card-menu';

const items = [{ id: 'site', label: 'Open on the site', icon: 'external' }];
const card = (props: Record<string, unknown>, heard: string[] = ['press', 'menu']): Offering => ({ props, hears: (event) => heard.includes(event) });

describe('a card’s own menu', () => {
  it('is offered by a card that gives items and hears `menu`', () => {
    expect(menuOf(card({ title: 'The General', menu: items }))).toEqual(items);
  });

  it('is none where the plugin gives no items, does not hear `menu`, or the card is disabled: a right click is as it was', () => {
    expect(menuOf(card({ title: 'The General' }))).toEqual([]);
    expect(menuOf(card({ menu: [] }))).toEqual([]);
    expect(menuOf(card({ menu: items }, ['press']))).toEqual([]);
    expect(menuOf(card({ menu: items, disabled: true }))).toEqual([]);
  });
});

describe('what a card’s menu was opened for', () => {
  const film = { id: 'f1', title: 'The General', subtitle: '1926', menu: items };

  it('is the same while the film and its items are, whatever else of the card changes', () => {
    expect(offerOf(card({ ...film, menu: items.map((i) => ({ ...i })), progress: 0.4, watched: true }))).toBe(offerOf(card(film)));
  });

  it('is another with another film, another label under the same id, or no menu any more', () => {
    for (const over of [{ id: 'f2' }, { title: 'Go West' }, { subtitle: '1927' }, { menu: [{ ...items[0], label: 'Remove' }] }, { menu: [] }, { disabled: true }]) {
      expect(offerOf(card({ ...film, ...over }))).not.toBe(offerOf(card(film)));
    }
    expect(offerOf(card(film, ['press']))).not.toBe(offerOf(card(film)));
  });
});

describe('what asks for a card’s menu', () => {
  const contextmenu = (over: Record<string, unknown>) => menuAsked({ type: 'contextmenu', clientX: 140, clientY: 260, ...over });
  const keydown = (key: string, over: Record<string, unknown> = {}) => menuAsked({ type: 'keydown', key, code: key, ...over });

  it('is a right click, and a Control-click, at the pointer', () => {
    expect(contextmenu({ button: 2 })).toEqual({ by: 'pointer', x: 140, y: 260 });
    expect(contextmenu({ button: 2, shiftKey: true })).toEqual({ by: 'pointer', x: 140, y: 260 });
    expect(contextmenu({ button: 0, ctrlKey: true })).toEqual({ by: 'pointer', x: 140, y: 260 });
  });

  it('is the menu key or Shift+F10, as a `contextmenu` with no button and as the key itself', () => {
    // Skathi's: button 0, no Control, wherever the pointer last was.
    expect(contextmenu({ button: 0 })).toEqual({ by: 'keyboard' });
    expect(contextmenu({ button: 0, shiftKey: true, clientX: 0, clientY: 0 })).toEqual({ by: 'keyboard' });
    expect(keydown('ContextMenu')).toEqual({ by: 'keyboard' });
    expect(keydown('ContextMenu', { shiftKey: true })).toEqual({ by: 'keyboard' });
    expect(keydown('F10', { shiftKey: true })).toEqual({ by: 'keyboard' });
    // Named by the physical key alone, as an engine may.
    expect(menuAsked({ type: 'keydown', key: 'Unidentified', code: 'ContextMenu' })).toEqual({ by: 'keyboard' });
  });

  it('is no other key, chord or button', () => {
    for (const [key, over] of [
      ['F10', {}],
      ['F10', { shiftKey: true, ctrlKey: true }],
      ['F10', { shiftKey: true, metaKey: true }],
      ['ContextMenu', { altKey: true }],
      ['Enter', {}],
      [' ', {}],
      ['m', { shiftKey: true }],
    ] as const) {
      expect(keydown(key, over)).toBeNull();
    }
    expect(contextmenu({ button: 1 })).toBeNull();
    expect(menuAsked({ type: 'click', button: 0, ctrlKey: true })).toBeNull();
    expect(menuAsked({ type: 'keyup', key: 'ContextMenu' })).toBeNull();
  });

  it('puts a menu asked for from the keyboard inside the card’s top left corner', () => {
    expect(menuPoint({ left: 100.4, top: 50.6 })).toEqual({ x: 100 + KEY_INSET, y: 51 + KEY_INSET });
  });
});
