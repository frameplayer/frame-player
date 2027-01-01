/**
 * The page's start-up and teardown, and the order is the point: what has to happen before the
 * window is shown (the files it was opened with, the restored geometry, a complete start screen)
 * comes first, then mpv is armed, then the listeners.
 */

import { beforeQuit } from './before-quit';
import { stopAllPlugins } from './plugins/runtime.svelte';
import { onboardingHeight } from './onboarding-size';
import { onboardingDue, startOnboarding } from './onboarding.svelte';
import { onMenuAction, onQuitAsked } from '$host/app';
import { onOpenFile, openFileReady, pictureShape, takeFullscreenRequest, takePendingFiles } from '$host/files';
import { onYtdlpProgress, setMenuLocale } from '$host/system';
import { join, resourceDir } from '$host/paths';
import { mainWindow, onScrollPhase, onWindowResizing } from '$host/window';
import { command, destroy } from '$host/mpv';
import { runMenuAction, syncAppMenu } from './app-menu';
import { playerHooks } from './bridge.svelte';
import { beforeWindowCloses, chrome, enterFullscreen, fullscreenPending, pokeUi, scheduleVeilRelease, setResizing } from './chrome.svelte';
import { holdBarsForStart } from './curtain.svelte';
import { home } from './home.svelte';
import { flushPosition, loadHistoryPrefs, maybeRecordPosition, rememberedShape } from './history.svelte';
import { isLocalFile } from './source';
import { initFramePosters, tickFramePoster } from './frame-poster';
// Registers itself with the history: a file entering it is looked up for its cover, when the viewer
// allowed it.
import './covers/covers.svelte';
import { locale, onLocale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { appliedAtStart, excludedAtStart } from './import-v1/pending';
import { forgetThumbsUnder } from '$host/thumbs';
import { refreshLeveling } from './leveling.svelte';
import { refreshAudioOutput } from './audio-output.svelte';
import {
  armClickSuppression,
  clearClickSuppression,
  initInput,
  loadDoubleClickInterval,
  onKeydown,
  resetWheelGesture,
} from './input.svelte';
import { opening, openResumeSnapshot } from './open.svelte';
import { menuLog, menuLogOn, noteMenuCause } from './menu-log';
import { dismissMenus, dismissOnOutsideClick, overlays } from './overlays.svelte';
import { IS_MAC } from './platform';
import { answerWindowRequests, windowAsked } from '$host/new-window';
import { keepGuestChanges, sendGuestChangesNow, startGuestSaving } from './guest-save';
import { arrivalsGoToNewWindow, isGuestWindow, openInNewWindow } from './new-window.svelte';
import { initPlayer, isUserConfKey, loadFiles, player, resyncState, startPlayer, watchOpens } from './player.svelte';
import { loadPlaylistPrefs } from './playlist.svelte';
import { initPortable } from './portable.svelte';
import { initWhatsNew } from './whats-new.svelte';
import { syncDebugLog } from './report.svelte';
import { primeResumeKnob, setPendingResume } from './resume.svelte';
import { loadSeekSteps } from './seek-steps.svelte';
import { initSeek, scheduleScrubEnd, seek } from './seek.svelte';
import { readLists, startScreen } from './start-screen.svelte';
import {
  cancelStep,
  flushStepThenCancel,
  schedulePrewarm,
  step,
  USE_STEP_ENGINE,
} from './step-engine.svelte';
import { initDeepLinks } from './sync/link.svelte';
import { addToQueue, initQueueMix } from './queue-mix.svelte';
import { setAsidePackages } from './plugins/link-install.svelte';
import { refreshDefaultApp } from './default-app.svelte';
import { loadThumbPrefs } from './thumbs.svelte';
import { clearTitleTimer } from './title.svelte';
import { settingsHaveKey } from './settings-place.svelte';
import { hideTooltip, initTooltips } from './tooltip.svelte';
import { loadTorrentPrefs } from './torrent.svelte';
import { secondSub } from './tracks.svelte';
import { checkForUpdate, watchConnection } from './updater.svelte';
import { initUpscale } from './upscale.svelte';
import {
  applyAlwaysOnTop,
  loadWindowPrefs,
  openAtShape,
  openTall,
  restoreGeometry,
  scheduleGeometrySave,
  scheduleMiniSnap,
  miniLiveResize,
  unstashMini,
  syncMenuChecks,
} from './window-prefs.svelte';
import { markZoomLuaLoaded, reclampPan } from './zoom.svelte';
import { loadAnnouncements } from './announce.svelte';
import { loadActivity, watchActivity } from './activity.svelte';

const unlisteners: Array<() => void> = [];

/// How long the window waits, hidden, for a launched file's header (`pictureShape`) before it is
/// shown at the default shape. A local file answers in a few milliseconds; a sleeping disk is not
/// worth holding the window for.
const SHAPE_WAIT_MS = 120;

/// `p`'s answer, or null once `ms` have passed without one.
function within<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(null), ms);
    void p.then(
      (v) => {
        clearTimeout(timer);
        done(v);
      },
      () => {
        clearTimeout(timer);
        done(null);
      },
    );
  });
}

/// The file the resume after an update reopens (`frameplayer.resume`), or null.
function resumePathOf(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const path = (JSON.parse(raw) as { path?: unknown } | null)?.path;
    return typeof path === 'string' && path ? path : null;
  } catch {
    return null;
  }
}

let resyncTimer: ReturnType<typeof setInterval> | undefined;
unlisteners.push(() => clearInterval(resyncTimer));

/// Drains the "Open with" files buffered in the host and opens them. Called from several places,
/// hence the re-entry guard: two drains at once would split the list between them.
let drainingFiles = false;
/// Asked for while one ran: the list is read once more, so a file that arrived after it was taken
/// does not wait for the next signal.
let drainAgain = false;
async function drainPendingFiles() {
  if (drainingFiles) {
    drainAgain = true;
    return;
  }
  drainingFiles = true;
  try {
    do {
      drainAgain = false;
      const paths = setAsidePackages(await takePendingFiles().catch(() => []));
      if (!paths.length) continue;
      // The viewer's switch: a film is playing, so what the system hands over opens beside it. Both
      // waits come before the loader's own watch, so they are watched here: an open begun during
      // either is newer than this arrival. The open is asked, not `player.filePath`, which names
      // the old film until the new one has loaded.
      const since = watchOpens();
      const apart = await arrivalsGoToNewWindow(paths);
      if (since.stale) continue;
      if (apart) {
        if (await openInNewWindow(paths)) continue;
        if (since.stale) continue;
      }
      // The mini player may be out of sight past an edge.
      void unstashMini();
      await loadFiles(paths);
    } while (drainAgain);
  } finally {
    drainingFiles = false;
  }
}

/**
 * What the page sets up on a running mpv, before the first file is handed over (`startPlayer`).
 * None of it is started before: a timer that polls nothing still wakes the process.
 */
async function mpvStarted() {
  void refreshLeveling();
  // Now that mpv can say which device it opened; until then the system's default stands in.
  void refreshAudioOutput();

  // First, because a script starts on its own thread and its hook has to be there for the first
  // file. Without it mpv keeps `exact`: a dub named after the film and a studio is not found.
  if (!isUserConfKey('audio-file-auto')) {
    await command('load-script', [await join(await resourceDir(), 'lua', 'dubs.lua')]).catch((e) =>
      console.warn('dubs.lua not loaded:', e),
    );
  }
  // Atomic zoom+pan. Loaded at runtime because, unlike the init option, this returns an error if
  // the build has no Lua or the path is wrong.
  try {
    const luaPath = await join(await resourceDir(), 'lua', 'zoompan.lua');
    await command('load-script', [luaPath]);
    markZoomLuaLoaded();
  } catch (e) {
    console.warn('zoompan.lua not loaded, zoom falls back:', e);
  }
  // The second subtitle's drawer (second-line.ts). No fallback: mpv's own drawing of the line can
  // only pin it to the frame's edge.
  try {
    await command('load-script', [await join(await resourceDir(), 'lua', 'sublines.lua')]);
    secondSub.drawer = true;
  } catch (e) {
    console.warn('sublines.lua not loaded, no second subtitle:', e);
  }
  initUpscale(await join(await resourceDir(), 'shaders'));

  // On the same timer as the resync, whose fresh mirrors the position bookkeeping needs.
  resyncTimer = setInterval(() => {
    // Not while a seek gesture runs: the resync's 34 reads each wait for mpv's core on the page's
    // thread, a hitch of the knob a second (KNOWN-ISSUES 66). The gesture owns the position
    // meanwhile.
    if (seek.dragging || seek.scrubbing) return;
    void resyncState().then(() => {
      maybeRecordPosition();
      tickFramePoster();
    });
  }, 1000);
}

/// `unloadPlayer`: what `mpvStarted` set up on mpv goes before it does.
function mpvLeaving() {
  clearInterval(resyncTimer);
  markZoomLuaLoaded(false);
  secondSub.drawer = false;
  // The dark fill stands in for the next mpv until it paints, as for the first.
  startScreen.videoReady = false;
}

export async function boot() {
  // A seek has to cancel a frame step in progress; through hooks, so that seek.svelte.ts does not
  // know the stepper.
  initSeek({
    stepMode: () => step.on,
    cancelStep,
    flushStepThenCancel,
    schedulePrewarm,
    useStepEngine: USE_STEP_ENGINE,
  });

  // The system's own double-click interval. Not awaited: the module's 500 ms default is right on
  // both platforms if the call is slow or fails.
  void loadDoubleClickInterval();
  // When the window was activated, for the click that did it (`activation` in input.svelte.ts).
  unlisteners.push(initInput());
  // Invitations to a shared viewing. Not awaited: the dialog one raises is a decision the viewer
  // has to make anyway.
  void initDeepLinks();
  // `FP_CAST_DEBUG` may have turned the verbose log on before the window existed, and the console
  // ring follows it.
  void syncDebugLog();
  // macOS: the context menu's item.
  void refreshDefaultApp();
  // What was asked to open is learned BEFORE the window is shown: the start screen must not flash
  // in front of the video. A plugin package among the files waits for the plugins to be read
  // (`setAsidePackages`).
  const initial = setAsidePackages(await takePendingFiles().catch(() => []));
  const resumeRaw = localStorage.getItem('frameplayer.resume');
  localStorage.removeItem('frameplayer.resume');
  if (initial.length || resumeRaw) {
    startScreen.showEmpty = false;
    if (initial.length) primeResumeKnob(initial[0]);
    // Safety net: the file may be gone or fail to open, and the start screen comes back. Not while
    // something is still being opened: a torrent restored after an update routinely takes longer
    // than this.
    const safetyNet = () => {
      if (player.filename !== null) return;
      if (opening.busy) {
        setTimeout(safetyNet, 1000);
        return;
      }
      startScreen.showEmpty = true;
      void readLists();
    };
    setTimeout(safetyNet, 5000);
  }
  // Decided here for the same reason: the start screen must not flash in front of onboarding. Never
  // in a window another player opened: its answers would end with it.
  const onboard = !isGuestWindow && !initial.length && !resumeRaw && onboardingDue(false);
  // The shape the picture will have, so the window is shown at it and does not move a second later
  // (`openAtShape`). A local file's header is read off this thread while the rest below runs, and
  // waited for no longer than `SHAPE_WAIT_MS`.
  const opensWith = initial[0] ?? resumePathOf(resumeRaw);
  const headerShape = opensWith && isLocalFile(opensWith) ? pictureShape({ path: opensWith }).catch(() => null) : null;
  if (onboard) startScreen.showEmpty = false;
  // On a Mac the bars wait for the demo's picture, before the window is shown (the cover does it on Windows).
  if (onboard && IS_MAC) holdBarsForStart();

  // Geometry strictly before show(): restoring an already visible window reads as a jump.
  loadHistoryPrefs();
  loadPlaylistPrefs();
  loadSeekSteps();
  loadThumbPrefs();
  loadTorrentPrefs();
  // **Awaited**: the start screen has to be complete in its first frame, its lists and the
  // announcement's badge included, and both are cheap reads of the disk with no request.
  // `loadActivity` comes before anything of this start is stored that says the player was used
  // before (`initWhatsNew` below).
  loadActivity();
  await loadAnnouncements(onboard);
  // On Windows the window is on screen already (shell/stored-frame.ts), and `startScreen.listed`
  // keeps the start screen's parts back until then.
  if (startScreen.showEmpty) await readLists();
  loadWindowPrefs();
  await restoreGeometry();
  // After `loadHistoryPrefs`: what is remembered about a private source is not read. The source's
  // own record first (a crop the viewer chose is in it), then the header, then the last shape seen
  // in its folder.
  if (opensWith) {
    const shape =
      rememberedShape(opensWith, false) ?? (headerShape && (await within(headerShape, SHAPE_WAIT_MS))) ?? rememberedShape(opensWith);
    await openAtShape(shape);
  }
  if (onboard) await openTall(onboardingHeight(IS_MAC ? 'macos' : 'windows', locale(), window.devicePixelRatio));
  void applyAlwaysOnTop();
  // The check marks after the language on purpose: a rebuild of the native menu replaces the items
  // and would leave them all unchecked.
  if (IS_MAC) {
    void setMenuLocale({ locale: locale() })
      .catch(() => {})
      .finally(() => syncMenuChecks());
  }

  // Shown only now that the page has painted: no flash, no jump. Focus is taken at once: after an
  // update restart the new process comes up behind whatever is in front.
  void mainWindow
    .show()
    .then(() => mainWindow.setFocus())
    .catch(() => {});

  unlisteners.push(
    onYtdlpProgress((percent) => {
      if (opening.ytdlpBusy) opening.ytdlpPct = percent;
    }),
  );

  // Armed here and created on the first open (`startPlayer`): on the start screen mpv would only
  // cost wakeups.
  unlisteners.push(...initPlayer(playerHooks, mpvStarted, mpvLeaving));
  // Launched with something to play: mpv is created now, and the open below waits on this same
  // start.
  if (initial.length || resumeRaw || onboard) void startPlayer();

  initFramePosters();

  initQueueMix();
  unlisteners.push(
    mainWindow.onDragDrop((event) => {
      const onQueue = 'position' in event && overQueue(event.position);
      overlays.queueDrop = onQueue && event.type !== 'drop';
      if (event.type === 'enter') {
        home.dragging = true;
        // mpv is created while the files are carried in (`pickAndLoadFiles` says why).
        void startPlayer();
      }
      else if (event.type !== 'over') home.dragging = false;
      if (event.type === 'drop' && event.paths.length > 0) {
        const films = setAsidePackages(event.paths);
        if (films.length && onQueue) void addToQueue(films.map((src) => ({ src })));
        else if (films.length) {
          void unstashMini();
          void loadFiles(films);
        }
      }
    }),
  );

  void initPortable();
  void initWhatsNew();

  // Shortly after the start and every 6 hours. Not in a window another player opened: the update is
  // that player's.
  unlisteners.push(watchActivity());
  const check = () => void (isGuestWindow || checkForUpdate());
  setTimeout(check, 3000);
  const updTimer = setInterval(check, 6 * 3600 * 1000);
  unlisteners.push(() => clearInterval(updTimer), watchConnection());

  const win = mainWindow;
  chrome.isMaximized = await win.isMaximized().catch(() => false);
  unlisteners.push(
    win.onResized(() => {
      void win
        .isMaximized()
        .then((m) => (chrome.isMaximized = m))
        .catch(() => {});
      // Fullscreen can also change from outside: keep the mirror honest.
      void win
        .isFullscreen()
        .then((f) => {
          // Not while a request of the page's own is on its way: mid-transition the
          // window answers the state on screen, not the one asked for.
          if (!fullscreenPending()) chrome.fullscreen = f;
        })
        .catch(() => {});
      // A little after the last resize event, about 2 frames.
      if (chrome.fsTransition) scheduleVeilRelease(60);
      // resizing the window changes the pan bounds
      reclampPan();
    }),
  );

  window.addEventListener('keydown', onKeydown);
  unlisteners.push(() => window.removeEventListener('keydown', onKeydown));

  // After a mouse click focus does not stay on the button: a stray Enter would press it again.
  // Keyboard focus (Tab) is left alone, since pointerup only comes from a mouse or touch.
  const blurOnPointerUp = (e: PointerEvent) => {
    const btn = (e.target as HTMLElement | null)?.closest('button');
    if (btn) btn.blur();
  };
  window.addEventListener('pointerup', blurOnPointerUp);
  unlisteners.push(() => window.removeEventListener('pointerup', blurOnPointerUp));

  unlisteners.push(initTooltips());

  const saveOnUnload = () => {
    flushPosition();
    sendGuestChangesNow();
  };
  window.addEventListener('beforeunload', saveOnUnload);
  unlisteners.push(() => window.removeEventListener('beforeunload', saveOnUnload));

  // A close asked by the system (Alt+F4, the taskbar). The window goes when the handler's promise
  // ends (`$host/window`).
  unlisteners.push(
    mainWindow.onCloseRequested(() => {
      // A close from here skips beforeunload: flush the position by hand.
      flushPosition();
      // And an additional window's last changes, that position among them.
      sendGuestChangesNow();
      // And what must be said first is said (before-quit.ts).
      return beforeQuit();
    }),
    // A macOS quit asks no window to close. Only what cannot be said in `beforeunload` waits here:
    // the position and an additional window's changes are written there, for these quits too.
    onQuitAsked(beforeQuit),
  );

  pokeUi();

  // The event is only a "look in the buffer" signal; the list itself is fetched by a command.
  unlisteners.push(
    onOpenFile(() => {
      void drainPendingFiles();
    }),
  );
  // The windows this player's guests ask it for (`$host/new-window`), those asked for before the
  // page listened included.
  unlisteners.push(
    windowAsked.on(() => {
      void answerWindowRequests();
      void keepGuestChanges();
    }),
  );
  void answerWindowRequests();
  void keepGuestChanges();
  // An additional window hands the first player what it changes, to be kept (guest-save.ts);
  // its own button closes it without a close request, so the last of it goes from there too.
  if (isGuestWindow) unlisteners.push(startGuestSaving(), beforeWindowCloses(sendGuestChangesNow));
  // A second, independent trigger: opening a file from Finder or Explorer activates the app, so the
  // file is picked up here if the signal failed to arrive.
  const onWindowFocus = () => void drainPendingFiles();
  window.addEventListener('focus', onWindowFocus);
  unlisteners.push(() => window.removeEventListener('focus', onWindowFocus));

  unlisteners.push(
    onMenuAction((action) => runMenuAction(action)),
  );
  // macOS: "Settings…" in the app's menu, in the page's language.
  syncAppMenu(locale());
  unlisteners.push(onLocale((next) => syncAppMenu(next)));

  // Both fire for every pixel of a drag, so the write is debounced.
  unlisteners.push(
    mainWindow.onMoved(() => {
      scheduleGeometrySave();
      scheduleMiniSnap();
    }),
  );
  unlisteners.push(mainWindow.onResized(() => scheduleGeometrySave()));
  // The command line's `-f`. After the resize handler above, which keeps the mirror and the
  // geometry right through the transition, and before the files, so a film opens into the size it
  // is watched at. Not awaited: the mirror that keeps the window's fits away is set in this same
  // tick, and a file held back until the transition lands raises the start screen. Taken in any
  // case and dropped for onboarding, which is laid out for a window.
  const fullscreenAsked = await takeFullscreenRequest().catch(() => false);
  if (fullscreenAsked && !onboard) {
    void enterFullscreen().catch((e) => console.warn('fullscreen request failed:', e));
  }
  void openFileReady().catch(() => {});
  // An import from version 1 was merged in before this page read its stores (`shell/import-first.ts`).
  if (appliedAtStart()) showOsd(t('osd.imported'));
  // A folder it excluded: the frames cached under it go.
  for (const folder of excludedAtStart()) {
    void forgetThumbsUnder({ folder }).catch((e) => console.warn('purging cached thumbnails failed:', e));
  }
  // After an update restart: the same file at the same position. A file from the arguments takes
  // priority.
  if (onboard) {
    void startOnboarding().then((up) => {
      // Not up because a file was opened meanwhile: the start screen is not for over a film.
      if (up || player.hasFile) return;
      startScreen.showEmpty = true;
      void readLists();
    });
  }
  if (initial.length) {
    void loadFiles(initial);
  } else if (resumeRaw) {
    try {
      const r = JSON.parse(resumeRaw) as { path: string; pos: number; paused: boolean };
      const letGo = setPendingResume(r.path, r.pos, r.paused);
      // A rejection is mpv failing to start (it is created by this open).
      void openResumeSnapshot(r.path).catch(() => false).then((opened) => {
        // Not opened, a torrent nobody has among them: opened by hand later, it starts as any other.
        if (!opened) letGo();
        // Not opened because another file was meanwhile: the start screen is not for over a film.
        if (opened || player.hasFile) return;
        startScreen.showEmpty = true;
        void readLists();
      });
    } catch {
      // corrupt entry — ignore
    }
  }

  // Capture phase, because buttons on the bars stop the propagation of their clicks.
  const closeMenusOnOutsideClick = (e: PointerEvent) => {
    // The menu of a text field stands outside its field in the page: a press there closes none of
    // it.
    if ((e.target as Element | null)?.closest?.('.cardmenu')) return hideTooltip(e.target);
    hideTooltip(e.target);
    // Cleared at the earliest event of a gesture: a native drag loop may have swallowed the click,
    // and the suppression would leak into the next press.
    clearClickSuppression();
    if (overlays.ctxAt && menuLogOn()) {
      noteMenuCause((e.target as Element | null)?.closest?.('.popmenu, .ctxmenu') ? 'press in a level' : 'press outside');
    }
    // This runs before the click on the video, and onVideoClick would see an already closed menu,
    // not recognize a "closing" click and toggle pause.
    if (dismissOnOutsideClick(e.target as HTMLElement | null)) armClickSuppression();
  };
  // macOS only.
  unlisteners.push(
    onWindowResizing((on) => {
      // The measurements put off for the resize run here, before the bars come back.
      setResizing(on);
      // A pinch holds no button, so the mini player's snap waits for the end of the resize.
      miniLiveResize(on);
      // Letting go of the edge counts as a mouse move, which the page did not see during the drag:
      // the bars come back, and their idle timer runs from now.
      if (!on) pokeUi();
    }),
  );
  unlisteners.push(
    onScrollPhase((fingersDown) => {
      seek.fingersDown = fingersDown;
      if (!seek.fingersDown) {
        // Fingers lifted — the gesture is now allowed to end.
        scheduleScrubEnd();
        resetWheelGesture();
      }
    }),
  );

  window.addEventListener('pointerdown', closeMenusOnOutsideClick, true);
  unlisteners.push(() => window.removeEventListener('pointerdown', closeMenusOnOutsideClick, true));

  // A click outside the window is outside the menus too, and the pointerdown above never sees it.
  // The window's own `blur`, no capture, so a focus moving inside the page does not reach it. Kept
  // open for the system file dialog ("Add file…" leaves its menu open so the new track shows up in
  // the list) and for the settings' own window (`settings-place.svelte.ts`).
  const closeMenusOnBlur = () => {
    // The verbose log's line (menu-log.ts): a blur while the context menu is up, and what kept it.
    if (overlays.ctxAt && menuLogOn()) {
      noteMenuCause('blur');
      menuLog(`window blur (file dialog ${chrome.fileDialogOpen ? 'open: kept' : 'no'}, settings key ${settingsHaveKey() ? 'yes: kept' : 'no'}, hasFocus ${document.hasFocus()})`);
    }
    if (chrome.fileDialogOpen || settingsHaveKey()) return;
    hideTooltip();
    dismissMenus('window blur', true);
  };
  window.addEventListener('blur', closeMenusOnBlur);
  unlisteners.push(() => window.removeEventListener('blur', closeMenusOnBlur));
}

/** Whether a point of the page, in physical px, is on the open queue. */
function overQueue({ x, y }: { x: number; y: number }): boolean {
  const box = overlays.menu === 'queue' ? document.querySelector('.menu.queue')?.getBoundingClientRect() : null;
  const k = window.devicePixelRatio || 1;
  return !!box && x / k >= box.left && x / k <= box.right && y / k >= box.top && y / k <= box.bottom;
}

export function shutdown() {
  for (const un of unlisteners) un();
  stopAllPlugins();
  clearTitleTimer();
  if (player.ready) void destroy();
}
