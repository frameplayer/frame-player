/**
 * The control bar's glyph style in force (`bar-icons.ts`), stored only when it is not the default.
 * Changed in Settings → Appearance; not in onboarding, which has no room for it.
 */
import { appearance } from './appearance.svelte';
import { BAR_ICONS_KEY, barIconLine, parseBarIconStyle, type BarIconStyle } from './bar-icons';

function read(): BarIconStyle {
  try {
    return parseBarIconStyle(localStorage.getItem(BAR_ICONS_KEY));
  } catch {
    return 'outline';
  }
}

class BarIconsState {
  style = $state<BarIconStyle>(read());
  line = $derived(barIconLine(this.style, appearance.drawn.width === 'floating'));
}

export const barIcons = new BarIconsState();

export function setBarIcons(style: BarIconStyle) {
  barIcons.style = style;
  try {
    if (style === 'outline') localStorage.removeItem(BAR_ICONS_KEY);
    else localStorage.setItem(BAR_ICONS_KEY, style);
  } catch {
    // not kept past this run
  }
}
