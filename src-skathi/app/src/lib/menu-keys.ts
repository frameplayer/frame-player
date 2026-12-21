/**
 * A card's menu and the keyboard (`CardMenu.svelte`, the start screen's cards and a plugin's): what a key does while it
 * is open, and whether the keyboard goes back to what opened it once it closes.
 *
 * Pure.
 */

/**
 * Close the menu; give the row at `focus` the keyboard; leave the key to the row it is pressed on; keep it from the player
 * (`hold`), and from the button under the menu that would take it as its press too (`drop`).
 */
export type MenuKey = 'close' | { focus: number } | 'row' | 'hold' | 'drop';

/**
 * What `key` does in a menu of `rows` rows, the row with the keyboard at `now` (-1: none, the menu itself). Escape and
 * Tab close it, and are heard by nothing under it: not the plugin's page, whose Escape goes back, nor the player. The
 * arrows go round the rows, Home and End to the first and the last; Enter and Space are the row's own press,
 * and nobody's while no row has the keyboard: the card under the menu would open. Any other key is kept from the
 * player's hotkeys.
 */
export function menuKey(key: string, rows: number, now: number): MenuKey {
  if (key === 'Escape' || key === 'Tab') return 'close';
  const step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
  if (step) return { focus: now < 0 ? (step > 0 ? 0 : rows - 1) : (now + step + rows) % rows };
  if (key === 'Home') return { focus: 0 };
  if (key === 'End') return { focus: rows - 1 };
  if (key === 'Enter' || key === ' ') return now < 0 ? 'drop' : 'row';
  return 'hold';
}

/**
 * Whether the keyboard goes back to what opened the menu, once it is gone: when the menu leaves it nowhere (the page,
 * or a row that went with it), never from where the viewer put it meanwhile, and never to an opener that is gone.
 */
export function givesBack<T>(
  opener: { readonly isConnected: boolean } | null | undefined,
  at: T | null,
  page: { readonly body: unknown; readonly documentElement: unknown },
  menu: { contains(node: T): boolean } | undefined,
): boolean {
  if (!opener?.isConnected) return false;
  return !at || at === page.body || at === page.documentElement || !!menu?.contains(at);
}
