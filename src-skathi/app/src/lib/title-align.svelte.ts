/**
 * Where the film's title starts, wherever it is shown (at the top, in the control bar): in the center, or
 * at the left. The viewer's plain choice: it follows no other choice of the look and clashes with none.
 */
import { tick } from 'svelte';
import { BAR_MOVED_EVENT } from './bar-place';

export const TITLE_ALIGNS = ['center', 'left'] as const;
export type TitleAlign = (typeof TITLE_ALIGNS)[number];

const KEY = 'frameplayer.titleAlign';

export function parseTitleAlign(raw: string | null): TitleAlign {
  return TITLE_ALIGNS.find((v) => v === raw) ?? 'center';
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

class Align {
  side = $state<TitleAlign>(parseTitleAlign(read()));
}

export const titleAlign = new Align();

export function setTitleAlign(v: TitleAlign) {
  titleAlign.side = v;
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // it simply will not survive a restart
  }
  // An island stands elsewhere now: the glass is told (shell/glass-content.ts).
  void tick().then(() => window.dispatchEvent(new Event(BAR_MOVED_EVENT)));
}
