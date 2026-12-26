/**
 * What the native menu bar asks for (the `menu` event, macOS: the items are built in the host's
 * `app_menu.{rs,m}`), answered with the same verbs the buttons and the hotkeys use.
 */

import { setAppMenuLanguage } from '$host/app';
import { toggleFullscreen } from './chrome.svelte';
import { openFileDialog, openLinkDialog } from './open.svelte';
import { openSettings, toggleInfo } from './overlays.svelte';
import { onboarding } from './onboarding.svelte';
import { canReveal, revealSource } from './reveal';
import { stepChapter } from './playback.svelte';
import { player } from './player.svelte';
import {
  fitWindowToVideo,
  setWindowFit,
  toggleMini,
  toggleWindowPref,
  toggleWindowShape,
  windowFit,
} from './window-prefs.svelte';

export function runMenuAction(id: string) {
  // Over onboarding only full screen: the menu bar is outside its shield and the keyboard's
  // routing. A file opened from here would load into the player onboarding stops, and a window
  // switch would save a preference that finishing it does not undo. About and Quit are AppKit's own
  // and never reach this.
  if ((onboarding.active || onboarding.starting) && id !== 'fullscreen') return;
  switch (id) {
    case 'settings': openSettings(); break;
    case 'open': void openFileDialog(); break;
    case 'open_link': void openLinkDialog(); break;
    case 'info': toggleInfo(player.hasFile); break;
    case 'mini': void toggleMini(); break;
    case 'chapter_prev': stepChapter(-1); break;
    case 'chapter_next': stepChapter(1); break;
    case 'reveal':
      if (canReveal(player.filePath)) void revealSource(player.filePath!).catch(() => {});
      break;
    case 'fullscreen': void toggleFullscreen(); break;
    case 'win_remember': toggleWindowPref('remember'); break;
    // Two check marks over one choice of three (`WindowFit`): each one unticked goes back to the
    // middle, or to nothing.
    case 'win_fit': toggleWindowShape(); break;
    case 'win_video_size': setWindowFit(windowFit() === 'size' ? 'shape' : 'size'); break;
    case 'win_ontop': toggleWindowPref('alwaysOnTop'); break;
    case 'win_snap': toggleWindowPref('snapMini'); break;
    case 'win_size_50': void fitWindowToVideo(0.5); break;
    case 'win_size_100': void fitWindowToVideo(1); break;
    case 'win_size_200': void fitWindowToVideo(2); break;
  }
}

/// Whether the host's app menu carries "Settings…" with Cmd+comma (macOS). While it does the chord
/// is the menu's, and the page lets it go (input.svelte.ts).
let menuHasSettings = false;
export function menuTakesSettings(): boolean {
  return menuHasSettings;
}

/// The engine builds the menu bar as the app starts, and it may not be there at the page's first
/// call: asked again a few times, 300 ms apart.
export function syncAppMenu(lang: string, tries = 10) {
  if (setAppMenuLanguage(lang)) menuHasSettings = true;
  else if (tries > 1 && !menuHasSettings) setTimeout(() => syncAppMenu(lang, tries - 1), 300);
}
