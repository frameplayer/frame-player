/// "Open in a new window": another window of the player, and the viewer's switch that sends every
/// file the system hands over to one.
///
/// **Off by default.** One window that takes the new file is what most players do and what version
/// 1 does (ROADMAP-v2 V2-13 has the count). With the switch on, a file opened from the system while
/// something plays goes to a new window; a player on its start screen still takes it itself, since
/// an empty window beside the film is what nobody asked for. A drop on the window and the open
/// dialog are aimed at this window and stay in it.
///
/// A new window is a process of its own with a copy of the settings (`$host/new-window`): what is
/// changed there, and what is watched there, is not kept. `isGuestWindow` is what the settings say
/// so by.
import { canOpenWindow, isGuestWindow, openWindow } from '$host/new-window';
import { extensionOf } from './format';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { AUDIO_EXTENSIONS, SUBTITLE_EXTENSIONS, player } from './player.svelte';

export { isGuestWindow };

const KEY = 'fp.newWindow';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class NewWindow {
  /// The viewer's switch: every file from the system in a window of its own.
  each = $state(stored());
  /// Whether this host can open one at all.
  get available(): boolean {
    return canOpenWindow();
  }
}

export const newWindow = new NewWindow();

/** Whether the switch is in the settings: where a window can be opened, and not in one that was. */
export function newWindowOffered(): boolean {
  return newWindow.available && !isGuestWindow;
}

/** The viewer's choice, kept (only when it is not the default). */
export function setEachInNewWindow(on: boolean): void {
  newWindow.each = on;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage refused: the choice lasts for this run */
  }
}

/**
 * Whether these files, arriving from the system now, go to a new window rather than into this one.
 * Not when all of them are subtitles or sound: those are tracks for the film that plays (or a song
 * this window decides about), and an empty window has nothing to attach them to. A film with its
 * subtitles goes together.
 */
export function arrivalsGoToNewWindow(paths: readonly string[]): boolean {
  if (!newWindow.each || !newWindow.available || !player.hasFile) return false;
  return paths.some((path) => {
    const ext = extensionOf(path);
    return !SUBTITLE_EXTENSIONS.includes(ext) && !AUDIO_EXTENSIONS.includes(ext);
  });
}

/** Another window, playing `paths` (none: its start screen). Says so when it cannot be opened. */
export async function openInNewWindow(paths: readonly string[] = []): Promise<boolean> {
  try {
    await openWindow({ paths });
    return true;
  } catch (e) {
    console.error('new window:', e);
    showOsd(t('osd.new_window_failed'));
    return false;
  }
}
