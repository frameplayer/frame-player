/**
 * A card's own menu (`menu` of `fp-card`), decided apart from its drawing (`Card.svelte`): which items a card
 * offers, which events ask for them, and where the menu stands. The menu itself is the start screen's
 * (`CardMenu.svelte`).
 */
import type { MenuItem } from './schema';

export interface Offering {
  readonly props: Readonly<Record<string, unknown>>;
  hears(event: string): boolean;
}

/** None on a disabled card, nor where the plugin does not hear `menu`: a right click there keeps its usual effect. */
export function menuOf(card: Offering): readonly MenuItem[] {
  const { menu, disabled } = card.props;
  if (disabled === true || !Array.isArray(menu) || !menu.length || !card.hears('menu')) return [];
  return menu as readonly MenuItem[];
}

/**
 * What an open menu was opened for: the film and its items, as the viewer saw them. A card that says
 * something else now closes its menu, so that a row read is the row chosen; a change of its progress or its
 * marks does not.
 */
export function offerOf(card: Offering): string {
  const { id, title, subtitle } = card.props;
  return JSON.stringify([id, title, subtitle, menuOf(card)]);
}

/** A `contextmenu` or a `keydown`, as far as asking for a menu goes. */
export interface Asking {
  readonly type: string;
  readonly button?: number;
  readonly key?: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly clientX?: number;
  readonly clientY?: number;
}

export type MenuAsk = { by: 'pointer'; x: number; y: number } | { by: 'keyboard' };

/**
 * Whether an event asks for a card's menu, and how. A `contextmenu` of the pointer is a right click (button
 * 2) or a Mac's Control-click (button 0 with Control); one with no button and no Control is the keyboard's,
 * as Skathi sends it. The keys themselves are taken as well, for an engine that makes no `contextmenu` of
 * them: `Card.svelte` opens the menu once for both.
 */
export function menuAsked(e: Asking): MenuAsk | null {
  if (e.type === 'keydown') {
    if (e.ctrlKey || e.altKey || e.metaKey) return null;
    const menuKey = e.key === 'ContextMenu' || e.code === 'ContextMenu';
    const shiftF10 = e.shiftKey === true && (e.key === 'F10' || e.code === 'F10');
    return menuKey || shiftF10 ? { by: 'keyboard' } : null;
  }
  if (e.type !== 'contextmenu') return null;
  if (e.button === 2 || (e.button === 0 && e.ctrlKey)) return { by: 'pointer', x: e.clientX ?? 0, y: e.clientY ?? 0 };
  return e.button === 0 ? { by: 'keyboard' } : null;
}

export const KEY_INSET = 12;

/**
 * Inside the card's top left corner, as a right click there would put it. The menu keeps itself inside the
 * window (`CardMenu`).
 */
export function menuPoint(card: { readonly left: number; readonly top: number }): { x: number; y: number } {
  return { x: Math.round(card.left + KEY_INSET), y: Math.round(card.top + KEY_INSET) };
}
