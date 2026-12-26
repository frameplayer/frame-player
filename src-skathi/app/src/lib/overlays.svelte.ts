/**
 * What is on top of the video, and what Escape takes away next.
 *
 * Four surfaces with one rule between them: at most one OSC menu, and a stack
 * that unwinds innermost first. It is a module rather than four `let`s in the
 * page because everything that *reacts* to an overlay needs to ask the same
 * question — the chrome must not fade out from under one, the skip offer must
 * not appear behind one, a click on the video closes one instead of pausing —
 * and each of those was reaching for a different variable.
 *
 * The link box is deliberately not here: it belongs to the flow that opens
 * things, and `closeTopmost` reaches for it rather than owning it. Which is the
 * whole distinction — this module knows the *order* of the surfaces, not what
 * any of them is for.
 */

import { untrack } from 'svelte';
import { FULLSCREEN_TAKES_SETTINGS, playerMinimized, restorePlayer } from '$host/settings-window';

import { cast, declineConversion } from './cast.svelte';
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

/// `more` is the overflow panel: the right-hand cluster folded into one
/// button when the bar is too narrow to carry it (see Controls.svelte). It is
/// a peer of the others rather than a container for them — picking a row in it
/// *replaces* it with the panel that row names, which is what keeps the rule
/// below (at most one OSC menu) true of it as well.
export type OscMenu = 'audio' | 'sub' | 'chapter' | 'queue' | 'cast' | 'more';

class Overlays {
  /// Which OSC menu is open, one at a time — they all hang off the same bar and
  /// two of them at once would overlap.
  menu = $state<OscMenu | null>(null);
  /// Where the right-click landed, or null when no menu is up. Only the point:
  /// the menu places itself from its own measured size.
  ///
  /// `sub` opens a submenu with it: the picture panel's key.
  ctxAt = $state<{ x: number; y: number; sub?: 'picture' } | null>(null);
  settings = $state(false);
  /// The settings section to open on, when a surface sends the viewer to one
  /// setting rather than to the sheet. Cleared when the sheet closes.
  settingsTab = $state<string | null>(null);
  /// The plugin whose own page the Plugins tab is to show, until it does (`SettingsDialog.svelte`).
  settingsPlugin = $state<string | null>(null);
  /// The sheet is showing its shortcuts tab, where Escape belongs to the key
  /// recorder: it cancels a recording, and a second press — made by somebody
  /// who could not tell the recording had already ended — closed the whole
  /// sheet. So there Escape closes nothing. Written by the sheet.
  settingsOnKeys = $state(false);
  info = $state(false);
  /// Watching together: getting into a room, and the room you are in. A panel
  /// beside the film and not a layer over it: it holds nothing up, dims nothing,
  /// and a click on the picture is the picture's.
  room = $state(false);
  /// The saved playlists (`PlaylistsDialog`).
  playlists = $state(false);
  /// Files are carried over the open queue: dropped there they are added to it.
  queueDrop = $state(false);
  /// It goes across the window, for want of room beside the film: then it is
  /// over the video like the rest. Written by the panel.
  roomCovers = $state(false);
  /// The third-party notices. Opened from the settings footer, so it is a layer
  /// *above* the sheet rather than a replacement for it — Escape has to give the
  /// settings back rather than close everything.
  licenses = $state(false);
  /// The issue report. Opened from the settings, a layer above them like the
  /// notices, for the same reason.
  report = $state(false);
  /// The control bar is folded into its overflow button, so whichever OSC menu
  /// is open was opened from a row in `more` and has somewhere to go back to.
  /// Written by `Controls`, which is the only thing that measures the bar; read
  /// by `MenuBack`. It belongs here for the same reason the rest of this module
  /// does — it is a fact about the ORDER of the surfaces, not about what any of
  /// them is for.
  folded = $state(false);
  /// Onboarding is up (onboarding.svelte.ts writes it): the bars stay, as
  /// under a menu, and nothing dims.
  onboarding = $state(false);
  /// The look's live editor over the film (look-live.svelte.ts): the bars stay, being what is edited, and
  /// a press on the picture is the picture's.
  look = $state(false);

  /// The two track menus share their whole body (list + delay stepper), which
  /// the chapter menu does not — and every call in there takes 'audio' | 'sub',
  /// so the narrowing has to survive into the markup.
  trackMenu = $derived(this.menu === 'audio' || this.menu === 'sub' ? this.menu : null);

  /// The settings are open in a window of their own (`settings-place.ts`), and with them what
  /// they raise, the notices and the report: none of it is then a layer of the player's window.
  settingsApart = $derived(this.settings && settingsAt.place === 'window');

  /// The settings, the notices or the report stand over the video, in the player's window.
  settingsSheet = $derived((this.settings || this.licenses || this.report) && !this.settingsApart);

  /// A menu or a dialog is up.
  /// Read by `initOverlays` too, which must not count the room.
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
 * Keep the window shell told. Two different questions and the narrower one is
 * not a detail: `overlayOpen` holds the chrome up, while `sheetOpen` also hides
 * the macOS traffic lights — which is right for a dialog that dims the window
 * and wrong for a menu hanging off the OSC.
 */
export function initOverlays() {
  $effect(() => {
    // The room's panel too when it does not cover the picture, and the open-a-
    // link field: each takes Escape for itself, so the countdown could not be
    // stopped from there.
    if (overlays.any || overlays.ctxAt || overlays.room || opening.linkOpen) dropAutoSkip();
  });
  // A menu or a panel opened in a mini player that is out of sight past an edge (by a key): it comes back for it, as for
  // a dialog (`Dialog.svelte`). Only as it opens, each on its own: one put away with a panel open stays away, the
  // room's too, which covers the window (`any`) once that is a tab.
  for (const open of [() => overlays.over, () => overlays.ctxAt, () => overlays.room, () => opening.linkOpen]) {
    $effect(() => {
      if (open()) untrack(() => void unstashMini());
    });
  }
  $effect(() => {
    // A plugin's answer to something the viewer waits for (the next episode refused): gone in seconds, and seen nowhere else.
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
      cast.offer !== null;
  });
}

/**
 * Open one OSC menu, or close it if it is the one already open.
 *
 * Each panel pulls what it needs on the way in rather than keeping a list warm:
 * the queue's titles are read from file headers and the chapter list is a long
 * chain of sub-property reads, neither of which is worth doing while the panel
 * is shut. Casting is the exception — the picker starts its own mDNS browse in
 * an effect, so its cleanup covers every way the panel closes (Escape, a click
 * outside, a session starting) and not only this one.
 */
/**
 * Open the settings: **the one way in**, whoever asks (a button, a key, the system's menu, the
 * context menu, a surface that sends the viewer to one section).
 *
 * Where they open is decided here and now, from the player's window as it is at this moment: the
 * sheet inside it, or a window of their own when it has no room for the sheet or is the mini
 * player (`choosePlace`). It is not decided again while they are open. A request made while they
 * are open opens nothing: it is counted, which brings their window to the front
 * (`SettingsHost`) and leads to the section it names (`SettingsDialog`).
 */
export function openSettings(tab: string | null = null) {
  // While they are open, one that names no section leads nowhere: not to the section of the request before it.
  if (tab || overlays.settings) overlays.settingsTab = tab;
  // Asked for while the player is in the Dock (the app menu, Cmd+comma; macOS): the player comes
  // back, and the settings with it. Wherever they open they are the player's: the sheet is drawn in
  // its window, and their own window is hidden while the player is away (`SettingsHost`).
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

/// Open the settings on one section — for a surface whose problem is a
/// setting, so the viewer lands on the field instead of hunting for its tab.
export function openSettingsAt(tab: string) {
  openSettings(tab);
}

/// Open the settings on one plugin's own page.
export function openPluginSettings(id: string) {
  overlays.settingsPlugin = id;
  openSettings('plugins');
}

/// The report closed, by any way out: its words and receipt go with it (`report-draft.svelte.ts`).
/// The only way the report is closed; a move of the settings between window and sheet is not one.
export function closeReport() {
  overlays.report = false;
  clearReportDraft();
}

export function closeSettings() {
  // What the settings raised in their own window goes with it: left up, it would
  // reappear as a layer of the player's.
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

export function toggleMenu(kind: OscMenu) {
  overlays.menu = overlays.menu === kind ? null : kind;
  if (overlays.menu === 'chapter') void loadChapters();
  else if (overlays.menu === 'queue') void openQueueMenu();
  // Named rather than "everything else that is not cast": `more` opens no list
  // of its own, and the exclusion list was already one entry from being wrong.
  else if (overlays.menu === 'audio' || overlays.menu === 'sub') void loadTracks();
}

async function openQueueMenu() {
  // Awaited, unlike the fire-and-forget it used to be: the title read that
  // follows works off the entries this produces, and firing it against the
  // previous list would leave the panel on the 1.2 s timer — which is the whole
  // thing this call exists to skip.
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
 * Escape unwinds one layer of whatever is open, innermost first, and only leaves
 * fullscreen once nothing else is left to close.
 *
 * Not a bindable action: it is about the surface stack rather than about
 * playback, which is also why `reservedReason()` refuses to hand the key to
 * anything else.
 */
export function closeTopmost() {
  // The settings in a window of their own are another window's stack: Escape pressed there
  // takes their innermost layer and nothing of the player's, and pressed in the player it takes
  // nothing of theirs (the keys of both windows arrive in this one document).
  const apart = overlays.settingsApart;
  // A plugin being downloaded or its card read: the progress sheet cannot be closed, and nothing under it
  // goes while it stands, in either window.
  const fetching = pluginDownloadShown();
  if (apart && settingsHaveKey()) {
    // A question about a plugin stands over the settings it was asked from; Escape is "no".
    if (plugins.ask) answerPluginAsk(false);
    else if (fetching) return;
    else if (overlays.licenses) overlays.licenses = false;
    else if (overlays.report) closeReport();
    else if (!overlays.settingsOnKeys) closeSettings();
    return;
  }
  // The VPN question is modal over whatever raised it — an open waits on it —
  // so it is the innermost thing there is. Escape is "through the VPN, this
  // time": the torrent still opens, only the route was being asked about.
  if (net.ask) {
    void answerVpnAsk('vpn', false);
    return;
  }
  // What is painted over the settings and over what they raised, and so goes before it.
  const overSettings = overlays.settings && (cast.offer !== null || share.dialog !== null);
  // A question about a plugin waits on its answer the same way; Escape is "no". With the settings
  // in a window of their own it is that window's (above). Asked from the settings in this window it
  // is painted with them, under the conversion offer and the room's film, which go first then (`Dialogs.svelte`).
  if (plugins.ask && !apart && !overSettings) {
    answerPluginAsk(false);
    return;
  }
  // The download sheet holds Escape while it is the top layer; what is raised over the settings
  // is painted above it (`Dialogs.svelte`) and is answered first.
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
  // Two layers inside one sheet, unwound innermost first exactly as the stack
  // rule says: a title's page gives the grid back, and only the grid closes the
  // panel. Escape collapsing the whole catalog from a release list would throw
  // away a search as well as a choice.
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
  // A plugin's section: its page gives the one before it back, and its first page closes it. After the
  // sheets drawn over it (the settings opened from a page of its) and before those drawn under it.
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
  // The end screen is a layer over the picture like the rest, and the last
  // one before the window itself: in fullscreen the first Escape uncovers the
  // final frame and only the second leaves.
  if (endOfFile.shown) {
    dismissEnd();
    return;
  }
  void exitFullscreen();
}

/**
 * A pointerdown landed outside whatever is open. Returns true when it closed
 * something, which is what tells the caller to swallow the click that follows —
 * a click that dismisses a menu must not also toggle pause.
 */
export function dismissOnOutsideClick(target: HTMLElement | null): boolean {
  let closed = false;
  // `.popmenu`: a level of the menu in a window of its own (PopupContextMenu): a press there is in
  // the same document.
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
 * The window stopped being the one in front — a click on the desktop or in
 * another app. The menus go, as a system menu would: a viewer reported
 * clicking the desktop to put the subtitle panel away, and it stayed. Only the
 * menus, not the dialogs — a dialog holds work (a search, a form) that a
 * glance at another window must not throw away.
 *
 * `keepQueue`: the queue stays. Files are dropped onto it, and they are taken from another app's window.
 */
export function dismissMenus(reason = 'dismissed', keepQueue = false) {
  if (overlays.ctxAt) closeContextMenu(reason);
  if (!keepQueue || overlays.menu !== 'queue') overlays.menu = null;
}

/**
 * A click on the video itself. Same verdict, without the "outside" test: the
 * video is outside everything.
 */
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
 * The context menu closes, and the verbose log says why (`menu-log.ts`, issue #140). Every way the page closes
 * it goes through here; the engine closing a level of its own accord is said by `PopupContextMenu`.
 */
export function closeContextMenu(reason: string) {
  if (!overlays.ctxAt) return;
  menuLog(`close: ${reason}`);
  overlays.ctxAt = null;
}
