/// Whether the context menu opens in windows of its own (`PopupContextMenu`) or inside the player's
/// (`ContextMenu`). On by default. The stored key `fp.popupMenu` has no control in the settings: "0"
/// keeps the menu inside the window (the kill switch). FPUI_GLASS_MENU (dev/menu-drive.ts) stands over
/// it for a run. Always inside where the host cannot open a window for it (`canPopupMenu`).
import { canPopupMenu } from '$host/popup-menu';

const KEY = 'fp.popupMenu';
const DEFAULT_ON = true;

function stored(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    return v === '1' ? true : v === '0' ? false : DEFAULT_ON;
  } catch {
    return DEFAULT_ON;
  }
}

class PopupMenu {
  /// What the viewer (or a run) asked for.
  wanted = $state(stored());
  /// What is in force.
  get on(): boolean {
    return this.wanted && canPopupMenu();
  }
}

export const popupMenu = new PopupMenu();

/** The viewer's choice, kept. */
export function setPopupMenu(on: boolean): void {
  popupMenu.wanted = on;
  try {
    // Only a choice against the default is kept, so the default can change under those who made none.
    if (on === DEFAULT_ON) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* storage refused: the choice lasts for this run */
  }
}

/** A run's choice (the developer switch): nothing is stored. */
export function setPopupMenuForced(on: boolean): void {
  popupMenu.wanted = on;
}
