/**
 * What is on top of the video, and what Escape takes away next: at most one OSC
 * menu, and a stack that unwinds innermost first. This module knows the *order*
 * of the surfaces, not what any of them is for: the link box is
 * `open.svelte.ts`'s, and `closeTopmost` only reaches for it.
 */

import { untrack } from 'svelte';
import { FULLSCREEN_TAKES_SETTINGS, playerMinimized, restorePlayer } from '$host/settings-window';

import { cast, castLink, declineConversion } from './cast.svelte';
import { pluginNotice } from './plugins/notice.svelte';
import { diag } from './cast-diagnosis.svelte';
import { whatsNew } from './whats-new.svelte';
import { closePost, surfaces } from './announce/shown.svelte';
import { catalog, closeCatalog, closeTitle } from './catalog.svelte';
import { chrome, exitFullscreen } from './chrome.svelte';
import { dismissEnd, dropAutoSkip, endOfFile } from './endscreen.svelte';
import { home, unwindHome } from './home.svelte';
import { cancelOpening, closeLinkBox, opening } from './open.svelte';
import { menuLog } from './menu-log';
import { loadChapters, loadTracks } from './player.svelte';
import { ensureQueueTitles, loadPlaylist } from './playlist.svelte';
import { answerPluginAsk, plugins } from './plugins/runtime.svelte';
import { pluginSection, unwindPluginSection } from './plugins/section.svelte';
import { clearReportDraft } from './report-draft.svelte';
import { choosePlace } from './settings-place';
import { canWindow, forcedPlace, requested, settingsAt, settingsHaveKey } from './settings-place.svelte';
import { subs } from './subs.svelte';
import { answerVpnAsk, net } from './torrent.svelte';
import { refuseTake, share } from './sync/share.svelte';
import { mini, unstashMini } from './window-prefs.svelte';

/// `more` is the overflow panel of a bar too narrow for its right-hand cluster (see Controls.svelte).
/// A peer of the others: a row in it *replaces* it with the panel it names.
export type OscMenu = 'audio' | 'sub' | 'chapter' | 'queue' | 'cast' | 'more';

class Overlays {
  /// Which OSC menu is open: one at a time, since they hang off the same bar.
  menu = $state<OscMenu | null>(null);
  /// Where the right-click landed, or null when no menu is up. `sub` opens a submenu with it: the
  /// picture panel's key.
  ctxAt = $state<{ x: number; y: number; sub?: 'picture' } | null>(null);
  settings = $state(false);
  /// The settings section to open on. Cleared when the sheet closes.
  settingsTab = $state<string | null>(null);
  /// The plugin whose own page the Plugins tab is to show, until it does (`SettingsDialog.svelte`).
  settingsPlugin = $state<string | null>(null);
  /// The sheet is showing its shortcuts tab, where Escape is the key recorder's and closes nothing.
  /// Written by the sheet.
  settingsOnKeys = $state(false);
  info = $state(false);
  /// Watching together. A panel beside the film: it dims nothing, and a click on the picture is the
  /// picture's.
  room = $state(false);
  /// The saved playlists (`PlaylistsDialog`).
  playlists = $state(false);
  /// Files are carried over the open queue: dropped there they are added to it.
  queueDrop = $state(false);
  /// The room's panel goes across the window, for want of room beside the film. Written by the panel.
  roomCovers = $state(false);
  /// The third-party notices: a layer *above* the settings, so Escape gives the settings back.
  licenses = $state(false);
  /// The issue report, a layer above the settings too.
  report = $state(false);
  /// The bar is folded into its overflow button, so an open OSC menu was opened from a row in `more`
  /// and goes back there. Written by `Controls`, read by `MenuBack`.
  folded = $state(false);
  /// Written by onboarding.svelte.ts: the bars stay, as under a menu, and nothing dims.
  onboarding = $state(false);
  /// The look's live editor over the film (look-live.svelte.ts): the bars stay, being what is edited, and
  /// a press on the picture is the picture's.
  look = $state(false);

  /// The two track menus share their whole body, whose calls take 'audio' | 'sub': the narrowing has
  /// to survive into the markup.
  trackMenu = $derived(this.menu === 'audio' || this.menu === 'sub' ? this.menu : null);

  /// The settings are open in a window of their own (`settings-place.ts`), and with them what
  /// they raise, the notices and the report: none of it is then a layer of the player's window.
  settingsApart = $derived(this.settings && settingsAt.place === 'window');

  /// The settings, the notices or the report stand over the video, in the player's window.
  settingsSheet = $derived((this.settings || this.licenses || this.report) && !this.settingsApart);

  /// A menu or a dialog is up. `initOverlays` reads it too and must not count the room.
  over = $derived(
    this.menu !== null ||
      this.settingsSheet ||
      this.playlists ||
      catalog.open ||
      pluginSection.open !== null ||
      (plugins.ask !== null && !this.settingsApart) ||
      net.ask !== null ||
      share.dialog !== null ||
      cast.offer !== null,
  );

  /// What can stand above onboarding's panel, for Escape to close first.
  overOnboarding = $derived(this.over || this.room);

  /// Something is over the video, so the chrome must not fade out from under it.
  any = $derived(this.onboarding || this.look || this.over || (this.room && this.roomCovers));
}

export const overlays = new Overlays();

/**
 * Keep the window shell told. `overlayOpen` holds the chrome up; `sheetOpen`,
 * for a dialog that dims the window, also hides the macOS traffic lights.
 */
export function initOverlays() {
  $effect(() => {
    // The room's panel beside the picture and the link field too: each takes Escape for itself, so
    // the countdown could not be stopped from there.
    if (overlays.any || overlays.ctxAt || overlays.room || opening.linkOpen) dropAutoSkip();
  });
  // A menu or a panel opened by a key in a stashed mini player brings it back. Only as it opens, each
  // on its own: one put away with a panel open stays away, the room's too, which covers the window
  // (`any`) once that is a tab.
  for (const open of [() => overlays.over, () => overlays.ctxAt, () => overlays.room, () => opening.linkOpen]) {
    $effect(() => {
      if (open()) untrack(() => void unstashMini());
    });
  }
  $effect(() => {
    // A plugin's answer to something the viewer waits for: gone in seconds, and shown nowhere else.
    if (pluginNotice.now) untrack(() => void unstashMini());
  });
  $effect(() => {
    chrome.overlayOpen = overlays.any;
    chrome.sheetOpen =
      overlays.settingsSheet ||
      overlays.playlists ||
      home.series !== null ||
      catalog.open ||
      pluginSection.open !== null ||
      (plugins.ask !== null && !overlays.settingsApart) ||
      net.ask !== null ||
      share.dialog !== null ||
      cast.offer !== null ||
      castLink.open;
  });
}

/**
 * Open the settings: **the one way in**, whoever asks.
 *
 * Where they open is decided now and not again while they are open: the sheet in
 * the player's window, or a window of their own when it has no room or is the
 * mini player (`choosePlace`). A request made while they are open is only
 * counted, which brings their window to the front (`SettingsHost`) and leads to
 * the section it names (`SettingsDialog`).
 */
export function openSettings(tab: string | null = null) {
  // While they are open, a request that names no section must not lead to the section of the one before.
  if (tab || overlays.settings) overlays.settingsTab = tab;
  // Asked for while the player is in the Dock (macOS): the player comes back first, since the sheet is
  // drawn in its window and their own window is hidden while it is away (`SettingsHost`).
  if (playerMinimized()) {
    settingsAt.bringing = true;
    restorePlayer();
  }
  if (overlays.settings) {
    requested(null);
    return;
  }
  requested(
    choosePlace({
      windowW: window.innerWidth,
      windowH: window.innerHeight,
      mini: mini.on,
      fullscreen: chrome.fullscreen,
      canWindow: canWindow(),
      forced: forcedPlace(),
      fullscreenWins: FULLSCREEN_TAKES_SETTINGS,
    }),
  );
  overlays.settings = true;
}

export function openSettingsAt(tab: string) {
  openSettings(tab);
}

export function openPluginSettings(id: string) {
  overlays.settingsPlugin = id;
  openSettings('plugins');
}

/// The only way the report is closed, its words and receipt with it (`report-draft.svelte.ts`). A move
/// of the settings between window and sheet does not come here.
export function closeReport() {
  overlays.report = false;
  clearReportDraft();
}

export function closeSettings() {
  // What the settings raised in their own window goes with it, or it would reappear in the player's.
  if (overlays.settingsApart) {
    overlays.licenses = false;
    closeReport();
  }
  overlays.settings = false;
  overlays.settingsTab = null;
  overlays.settingsPlugin = null;
  settingsAt.carry = null;
  settingsAt.bringing = false;
}

/// Open one OSC menu, or close it if it is the one already open. Each panel reads what it needs on the
/// way in; the cast picker starts its own mDNS browse in an effect, so every way of closing ends it.
export function toggleMenu(kind: OscMenu) {
  overlays.menu = overlays.menu === kind ? null : kind;
  if (overlays.menu === 'chapter') void loadChapters();
  else if (overlays.menu === 'queue') void openQueueMenu();
  else if (overlays.menu === 'audio' || overlays.menu === 'sub') void loadTracks();
}

async function openQueueMenu() {
  // Awaited: the title read works off the entries this produces.
  await loadPlaylist();
  ensureQueueTitles();
}

export function toggleInfo(hasFile: boolean) {
  if (!hasFile) return;
  overlays.info = !overlays.info;
}

/** Whether a plugin's download sheet stands (`link-install.svelte.ts` says, which imports this module). */
let pluginDownloadShown: () => boolean = () => false;
export function setPluginDownloadShown(shown: () => boolean): void {
  pluginDownloadShown = shown;
}

/**
 * Escape unwinds one layer of whatever is open, innermost first, and leaves
 * fullscreen only once nothing else is left. Not a bindable action:
 * `reservedReason()` refuses to hand the key to anything else.
 */
export function closeTopmost() {
  // The settings in a window of their own are another stack: Escape there takes nothing of the
  // player's, and here nothing of theirs (the keys of both windows arrive in this one document).
  const apart = overlays.settingsApart;
  // The download's progress sheet cannot be closed, and nothing under it goes while it stands.
  const fetching = pluginDownloadShown();
  if (apart && settingsHaveKey()) {
    // A question about a plugin; Escape is "no".
    if (plugins.ask) answerPluginAsk(false);
    else if (fetching) return;
    else if (overlays.licenses) overlays.licenses = false;
    else if (overlays.report) closeReport();
    else if (!overlays.settingsOnKeys) closeSettings();
    return;
  }
  // The VPN question is modal over whatever raised it: an open waits on it. Escape is "through the
  // VPN, this time", and the torrent still opens.
  if (net.ask) {
    void answerVpnAsk('vpn', false);
    return;
  }
  // Painted over the settings, and so goes before them.
  const overSettings = overlays.settings && (cast.offer !== null || share.dialog !== null);
  // A question about a plugin; Escape is "no". Asked from the settings in this window, it is painted
  // under the conversion offer and the room's film, which go first then (`Dialogs.svelte`).
  if (plugins.ask && !apart && !overSettings) {
    answerPluginAsk(false);
    return;
  }
  if (fetching && !overSettings) return;
  // "Convert for the TV?" waits on its answer as the VPN question does; Escape is "no".
  if (cast.offer) {
    declineConversion();
    return;
  }
  // Sharing the room's film, asked of the sender or of a guest; Escape is "no".
  if (share.dialog) {
    if (share.dialog === 'take') refuseTake();
    else share.dialog = null;
    return;
  }
  if (opening.linkOpen) {
    closeLinkBox();
    return;
  }
  if (overlays.playlists) {
    overlays.playlists = false;
    return;
  }
  // Two layers in one sheet: a title's page gives the grid back, and only the grid closes the panel.
  if (catalog.open) {
    if (catalog.picked) closeTitle();
    else closeCatalog();
    return;
  }
  if (subs.open) {
    subs.open = false;
    return;
  }
  if (overlays.info) {
    overlays.info = false;
    return;
  }
  if (overlays.licenses && !apart) {
    overlays.licenses = false;
    return;
  }
  if (overlays.report && !apart) {
    closeReport();
    return;
  }
  if (overlays.settings && !apart) {
    if (!overlays.settingsOnKeys) closeSettings();
    return;
  }
  // A plugin's section: its page gives the one before it back. After the sheets drawn over it and
  // before those drawn under it.
  if (unwindPluginSection()) return;
  if (opening.pick) {
    opening.pick = null;
    return;
  }
  if (opening.feedPick) {
    opening.feedPick = null;
    return;
  }
  if (opening.updateFor) {
    // A swap under way is seen through, as its × says too.
    if (!opening.updateBusy) opening.updateFor = null;
    return;
  }
  if (castLink.open) {
    castLink.open = false;
    return;
  }
  if (diag.open) {
    diag.open = false;
    return;
  }
  // Painted under the sheets above (`Dialogs.svelte` draws them first), so they close after them.
  if (surfaces.post) {
    closePost();
    return;
  }
  if (whatsNew.open) {
    whatsNew.open = false;
    return;
  }
  if (overlays.ctxAt) {
    closeContextMenu('escape (page)');
    return;
  }
  if (overlays.menu) {
    overlays.menu = null;
    return;
  }
  if (overlays.look) {
    overlays.look = false;
    return;
  }
  // Under the dialogs and the menus, which open over it.
  if (overlays.room) {
    overlays.room = false;
    return;
  }
  // The home screen's own: a series' episodes, its search, the whole list.
  if (unwindHome()) return;
  // The torrent being looked for: its plate has a button that does the same.
  if (cancelOpening()) return;
  // The last layer before the window itself: in fullscreen the first Escape uncovers the final frame.
  if (endOfFile.shown) {
    dismissEnd();
    return;
  }
  void exitFullscreen();
}

/**
 * A pointerdown landed outside whatever is open. True when it closed something:
 * the caller swallows the click that follows, or it would also toggle pause.
 */
export function dismissOnOutsideClick(target: HTMLElement | null): boolean {
  let closed = false;
  // `.popmenu`: the menu in a window of its own (PopupContextMenu); a press there is in this document.
  if (overlays.ctxAt && !target?.closest('.ctxmenu, .popmenu')) {
    closeContextMenu('press outside (page)');
    closed = true;
  }
  if (overlays.menu && !target?.closest('.menu') && !target?.closest('.menu-toggle')) {
    overlays.menu = null;
    closed = true;
  }
  return closed;
}

/**
 * The window stopped being the one in front: the menus go, as a system menu
 * would. Not the dialogs, which hold work (a search, a form). `keepQueue`: files
 * are dropped onto the queue from another app's window.
 */
export function dismissMenus(reason = 'dismissed', keepQueue = false) {
  if (overlays.ctxAt) closeContextMenu(reason);
  if (!keepQueue || overlays.menu !== 'queue') overlays.menu = null;
}

/** A click on the video itself, which is outside everything. */
export function dismissTopmostOnClick(): boolean {
  if (overlays.ctxAt) {
    closeContextMenu('click on the picture');
    return true;
  }
  if (overlays.menu) {
    overlays.menu = null;
    return true;
  }
  return false;
}

/**
 * The one way the page closes the context menu; the verbose log says why (`menu-log.ts`). The engine
 * closing a level by itself is said by `PopupContextMenu`.
 */
export function closeContextMenu(reason: string) {
  if (!overlays.ctxAt) return;
  menuLog(`close: ${reason}`);
  overlays.ctxAt = null;
}
