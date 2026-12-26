/**
 * The context menu's lines in the verbose log: each level opening and closing with its reason, the
 * presses and clicks that reach a row, the window's blur. The host writes its half under the same
 * `[menu]` prefix (`menu_watch.m`), so AppKit, the engine and the page read in one order.
 *
 * Nothing is written while the verbose log is off. A row is named by its level, its place and its
 * glyph (`top#9:gear`), never by its label, which may carry a file's name. A leaf, so every module
 * that closes a menu can import it.
 */
import { verboseConsole } from './console-log';

export function menuLogOn(): boolean {
  return verboseConsole();
}

/**
 * One line, `HH:MM:SS.mmm [menu] page …`, while the verbose log is on. It carries its own time: the
 * copy the engine forwards to the host's log (`[js] …`) has none.
 */
export function menuLog(line: string): void {
  if (verboseConsole()) console.info(`${new Date().toISOString().slice(11, 23)} [menu] page ${line}`);
}

export function rowId(level: string, index: number, glyph: string | null): string {
  return `${level}#${index}${glyph ? `:${glyph}` : ''}`;
}

export function rowOfTarget(target: EventTarget | null, root: Element, level: string): string | null {
  const row = (target as Element | null)?.closest?.('[role="menuitem"], .menu-item, .speedopt, [data-sk-menu-row]');
  if (!row || !root.contains(row)) return null;
  const rows = Array.from(root.querySelectorAll('[role="menuitem"], .menu-item, .speedopt, [data-sk-menu-row]'));
  return rowId(level, rows.indexOf(row), row.querySelector('[data-glyph]')?.getAttribute('data-glyph') ?? null);
}

/// What the page saw just before a level closed without being asked to.
const causes = new Map<string, number>();

export function noteMenuCause(kind: string, now = performance.now()): void {
  if (menuLogOn()) causes.set(kind, now);
}

/** The causes seen within `within` ms before `now`, nearest first: `escape 12ms, blur 40ms`. */
export function describeCauses(seen: ReadonlyMap<string, number>, now: number, within = 1000): string {
  const recent = [...seen]
    .map(([kind, at]) => [kind, now - at] as const)
    .filter(([, ago]) => ago >= 0 && ago <= within)
    .sort((a, b) => a[1] - b[1]);
  return recent.length ? recent.map(([kind, ago]) => `${kind} ${Math.round(ago)}ms`).join(', ') : 'none seen';
}

export function recentCauses(now = performance.now()): string {
  return describeCauses(causes, now);
}

let said = false;

/** True the first time in a session: for the facts that are written once. */
export function firstMenuOfSession(): boolean {
  if (said) return false;
  said = true;
  return true;
}
