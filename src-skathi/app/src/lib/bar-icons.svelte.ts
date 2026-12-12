/**
 * The control bar's glyph set in force (`bar-icons.ts`): the viewer's choice, stored only when made
 * by hand, and what it resolves to under the bar in force. Changed in Settings → Appearance; not in
 * onboarding, which has no room for it.
 */
import { appearance } from './appearance.svelte';
import { BAR_ICONS_KEY, parseBarIconChoice, resolveBarIcons, type BarIconChoice, type BarIconSet } from './bar-icons';

function read(): BarIconChoice {
  try {
    return parseBarIconChoice(localStorage.getItem(BAR_ICONS_KEY));
  } catch {
    return 'auto';
  }
}

class BarIconsState {
  choice = $state<BarIconChoice>(read());
  set = $derived<BarIconSet>(resolveBarIcons(this.choice, appearance.look.bar));
}

export const barIcons = new BarIconsState();

export function setBarIcons(choice: BarIconChoice) {
  barIcons.choice = choice;
  try {
    if (choice === 'auto') localStorage.removeItem(BAR_ICONS_KEY);
    else localStorage.setItem(BAR_ICONS_KEY, choice);
  } catch {
    // not kept past this run
  }
}
