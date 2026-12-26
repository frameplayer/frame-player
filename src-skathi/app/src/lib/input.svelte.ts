/**
 * Everything the viewer does with a key, a wheel or a pointer, and which verb it becomes.
 *
 * While casting, the window is a remote. That rule lives in `playback.svelte.ts`, whose verbs route
 * themselves; the one branch here is the click, where the two transports want different gestures.
 */

import { clickAction, doubleInForce } from './video-click';
import { demo } from './demo.svelte';
import { habitsPauseKey, panelKey } from './onboarding-steps';
import { finishOnboarding, onboarding, primaryStep, tryPause, tryingHabits, tryScrub } from './onboarding.svelte';
import { doubleClickTime, scrollSource } from '$host/input';
import { mainWindow } from '$host/window';

import { ActivationGate } from './activation';
import { audioScreen } from './audio-screen.svelte';
import { chrome, closeWindow, exitFullscreen, pointerHeld, pokeUi, toggleFullscreen } from './chrome.svelte';
import { backToStart } from './start-screen.svelte';
import { copiesSelection, dropStraySelection, inTextField } from './dom';
import { endOfFile, openFromEnd, refuseAutoSkip, takeSkip } from './endscreen.svelte';
import { menuTakesSettings } from './app-menu';
import { actionFor, chordOf, codeOf, isDigitJump, type ActionId } from './keys.svelte';
import { toggleLeveling } from './leveling.svelte';
import { openFileDialog, openLinkDialog } from './open.svelte';
import { closeContextMenu, closeTopmost, dismissTopmostOnClick, openSettings, overlays, toggleInfo } from './overlays.svelte';
import { settingsHaveKey } from './settings-place.svelte';
import { menuLog } from './menu-log';
import {
  advance,
  holdSpeed,
  releaseSpeed,
  setSpeed,
  showTime,
  stepSpeed,
  type SpeedHold,
  nudgeVolume,
  playback,
  refusedBySession,
  seekBy,
  seekFraction,
  stepChapter,
  stepFrame,
  toggleMute,
  togglePause,
} from './playback.svelte';
import { raiseTip, VOLUME_CONTROL } from './tooltip.svelte';
import { DELAY_STEP, clearAbLoop, cycleAbLoop, cycleLoop, player } from './player.svelte';
import { copyScreenshot, saveScreenshot } from './screenshot';
import { endKeyScrub, scrubBy } from './seek.svelte';
import { seekSteps } from './seek-steps.svelte';
import { ADJUST_KEY_STEP, nudgeAdjust, resetAdjust } from './picture-adjust.svelte';
import { redo, undo } from './undo';
import { cycleUpscale } from './upscale.svelte';
import { trashCurrentFile } from './trash';
import { cycleSubtitles, toggleSubtitles } from './subtitle-choice.svelte';
import { nudgeDelayHere, nudgeSubScale, toggleSecondSubs } from './tracks.svelte';
import { mini, toggleMini, toggleWindowShape, windowPrefs } from './window-prefs.svelte';
import { isZoomed, panBy, resetZoom, zoomAt } from './zoom.svelte';
import { zoomStep } from './zoom-step';
import { SpeedWheel, WheelGesture, speedModHeld, systemInverted, unshiftSideways, wheelFeel, wheelModeFor, type WheelFeel, type WheelInput } from './wheel';
import { IS_MAC } from './platform';

/// The system's double-click interval, ms; the default on both platforms until it is read.
let doubleClickMs = 500;

export async function loadDoubleClickInterval() {
  const ms = await doubleClickTime().catch(() => 0);
  if (ms > 0) doubleClickMs = ms;
}

/**
 * A click that brings the window forward is not also a command: it would pause on every return to
 * the player. So a click on the picture counts once the window has been active for the system's
 * double-click interval, and a double click on an inactive window goes straight to fullscreen.
 *
 * Two signals: at the activating click `document.hasFocus()` is still false in WebKit's order, and
 * the `focus` event covers the other one. macOS only: on Windows the activating click is an
 * ordinary one.
 */
const activation = new ActivationGate(IS_MAC);

export function initInput(): () => void {
  const onFocus = () => activation.activated(performance.now());
  // Capture, so a control stopping its own press cannot leave the previous one recorded.
  const onPress = (e: PointerEvent) => {
    if (e.button === 0) pressTarget = e.target;
    dropStraySelection(e.target, window.getSelection?.());
  };
  // A key or a button let go in another window is never heard of here.
  const onBlur = () => {
    endHold();
    endKeyHold();
    endKeyScrub();
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener('keyup', onKeyup);
  window.addEventListener('pointerdown', onPress, true);
  return () => {
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('keyup', onKeyup);
    window.removeEventListener('pointerdown', onPress, true);
  };
}

function clickActivatesWindow(): boolean {
  return activation.swallows(performance.now(), document.hasFocus(), doubleClickMs);
}

/// A drag or a pan just ended, so the click that follows is its tail. Cleared by the next
/// pointerdown and not by a timer, which a longer drag would outlast.
let suppressNextClick = false;
/// The press became a drag or a pan. Beside the flag above, which the click clears: a drag from the
/// second press of a double click ends in a click and then a double click, and that is no
/// fullscreen either.
let pressDragged = false;

export function armClickSuppression() {
  suppressNextClick = true;
}

export function clearClickSuppression() {
  suppressNextClick = false;
  pressDragged = false;
}

/// Whether the click being handled is the tail of a drag, for a surface over the video whose own
/// click means something. The flag is left for `onVideoClick` to clear.
export function clickEndsDrag(): boolean {
  return suppressNextClick;
}

// Dragging the picture moves the window (past 5 px, so a click stays a click); zoomed in, it pans.
let videoDragStart: { x: number; y: number } | null = null;
let panning = false;
let panMoved = false;
let panLast: { x: number; y: number } | null = null;

/// A press held on the picture without moving plays faster until it ends (`holdSpeed`), after this
/// many ms. Shorter it is a click, and moved it is a drag or a pan.
const HOLD_MS = 500;
let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
let pressHold: SpeedHold | null = null;

function armHold(e: PointerEvent) {
  endHold();
  // Not a press that brings the window forward, nor one that has just put a menu away: boot.ts
  // closes it in the capture phase and leaves the flag.
  if (suppressNextClick || clickActivatesWindow()) return;
  const surface = e.currentTarget as HTMLElement;
  const { pointerId, clientX: x, clientY: y } = e;
  const timer = setTimeout(() => {
    hold = null;
    pressHold = holdSpeed();
    if (!pressHold) return;
    suppressNextClick = true;
    // From here the hand may shake.
    videoDragStart = null;
    panning = false;
    panLast = null;
    surface.setPointerCapture(pointerId);
  }, HOLD_MS);
  hold = { x, y, timer };
}

function disarmHold() {
  if (hold) clearTimeout(hold.timer);
  hold = null;
}

/// Let go, taken away by the system, or the window lost the keyboard.
export function endHold() {
  disarmHold();
  releaseSpeed(pressHold);
  pressHold = null;
}

/// The chord that holds the speed, until it comes up. Only one that took it: another key coming up
/// must not end a hold of the picture's.
let heldChord: string | null = null;
let keyHold: SpeedHold | null = null;

function endKeyHold() {
  heldChord = null;
  releaseSpeed(keyHold);
  keyHold = null;
}

const MODIFIERS: Record<string, string> = { Control: 'ctrl+', Alt: 'alt+', Shift: 'shift+', Meta: 'meta+' };

/// Any part of the chord coming up ends it: macOS sends no keyup for a letter while ⌘ is down.
export function onKeyup(e: KeyboardEvent) {
  endKeyScrub();
  if (heldChord === null) return;
  const modifier = MODIFIERS[e.code.replace(/(Left|Right)$/, '')];
  if (e.code !== codeOf(heldChord) && !(modifier && heldChord.includes(modifier))) return;
  endKeyHold();
}

let castClickTimer: ReturnType<typeof setTimeout> | null = null;

/// Where the last press landed. The browser sends `click` to the common ancestor of the press and
/// the release, and `dblclick` to where the release was: a double click on the Windows title bar
/// maximizes the window on its second press, the window grows, and the release lands on the
/// picture, which must not take it for fullscreen.
let pressTarget: EventTarget | null = null;

function releasedWherePressed(e: MouseEvent): boolean {
  return pressTarget instanceof Node && e.target instanceof Node && pressTarget.contains(e.target);
}

export function onVideoPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !player.hasFile) return;
  // The picture itself, or a surface that stands in for it (`data-drag-surface`: the end screen's
  // backdrop).
  const target = e.target as HTMLElement | null;
  if (target !== e.currentTarget && target?.dataset.dragSurface === undefined) return;
  armHold(e);
  // While a television plays, a zoom left from before the cast does not make the press a pan: the
  // window is dragged.
  if (isZoomed() && !playback.remote) {
    panning = true;
    panMoved = false;
    panLast = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    return;
  }
  if (chrome.fullscreen || chrome.isMaximized) return;
  videoDragStart = { x: e.clientX, y: e.clientY };
}

export function onVideoPointerMove(e: PointerEvent) {
  if (hold && (e.clientX - hold.x) ** 2 + (e.clientY - hold.y) ** 2 > 25) disarmHold();
  if (panning && panLast) {
    const mx = e.clientX - panLast.x;
    const my = e.clientY - panLast.y;
    panLast = { x: e.clientX, y: e.clientY };
    if (mx === 0 && my === 0) return;
    panMoved = true;
    panBy(mx, my);
    return;
  }
  if (!videoDragStart) return;
  const dx = e.clientX - videoDragStart.x;
  const dy = e.clientY - videoDragStart.y;
  if (dx * dx + dy * dy > 25) {
    videoDragStart = null;
    // The system's drag swallows pointerup, but the click can still arrive; the host's own (the
    // mini player on a Mac) sends both.
    suppressNextClick = true;
    pressDragged = true;
    void (async () => {
      if (await mainWindow.startDragging()) pointerHeld();
    })();
  }
}

export function onVideoPointerUp(e: PointerEvent) {
  endHold();
  if (panning) {
    panning = false;
    panLast = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    if (panMoved) suppressNextClick = pressDragged = true;
  }
  videoDragStart = null;
}

export function onVideoClick(e: MouseEvent) {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  // Closing the menu is what the click was for.
  if (dismissTopmostOnClick()) return;
  if (e.target !== e.currentTarget || !releasedWherePressed(e)) return;
  // What the viewer gave the click to (`video-click.ts`). The second click of a double click is not
  // fullscreen again.
  const does = clickAction(windowPrefs.clicks, e.detail);
  if (does === 'none') return;
  // See `activation`.
  if (clickActivatesWindow()) return;
  if (does === 'fullscreen') {
    void toggleFullscreen();
    return;
  }
  // Pause at once, without waiting for a double click: the system's threshold is up to half a
  // second on the player's most frequent action. The browser sends click, click, dblclick, so the
  // second click undoes the first one's pause and `dblclick` does fullscreen alone. A double click
  // on a paused film plays 150–300 ms of it: an accepted trade-off, do not "fix" it.
  //
  // While casting it is the other way round: a pause and a resume restart the television's decoder.
  // There the click waits out the system's double-click interval and a double click cancels it;
  // with nothing on a double click there is nothing to wait for.
  if (playback.remote && doubleInForce(windowPrefs.clicks) === 'none') {
    if (e.detail < 2) togglePause();
    return;
  }
  if (playback.remote) {
    clearCastClick();
    castClickTimer = setTimeout(castClickDone, doubleClickMs);
    return;
  }
  togglePause();
}

/// The casting screen's click: the same deferral, without the target check, for every part of the
/// card is "the picture".
export function onCastScreenClick(e: MouseEvent) {
  // The tail of a window drag started on the card. Read, not cleared: the click goes on to
  // `onVideoClick`.
  if (suppressNextClick) return;
  if (dismissTopmostOnClick()) return;
  const does = clickAction(windowPrefs.clicks, e.detail);
  if (does === 'none') return;
  if (clickActivatesWindow()) return;
  if (does === 'fullscreen') {
    void toggleFullscreen();
    return;
  }
  if (doubleInForce(windowPrefs.clicks) === 'none') {
    if (e.detail < 2) togglePause();
    return;
  }
  clearCastClick();
  castClickTimer = setTimeout(castClickDone, doubleClickMs);
}

/// The television's pause, once no second click made it a double; nothing if the cast has ended
/// meanwhile, when it would pause the film just handed back.
function castClickDone() {
  castClickTimer = null;
  if (playback.remote) togglePause();
}

export function clearCastClick() {
  if (castClickTimer !== null) {
    clearTimeout(castClickTimer);
    castClickTimer = null;
  }
}

/// The picture panel from the keyboard: the context menu near the top left with its picture submenu
/// out, so the middle of the frame stays in view. The same key closes it.
function togglePictureMenu() {
  if (overlays.ctxAt) {
    closeContextMenu('picture key');
    return;
  }
  if (!player.hasFile) return;
  menuLog('ask: picture key');
  overlays.ctxAt = { x: 24, y: 64, sub: 'picture' };
}

/// For the verbose log. The keyboard's (the menu key, Shift+F10) comes with no button and no
/// pointer.
function contextVia(e: MouseEvent): string {
  if (e.button === 0 && e.ctrlKey) return 'ctrl-click';
  if (e.button === 2) return 'right click';
  if (e.detail === 0 && e.screenX === 0 && e.screenY === 0) return 'keyboard';
  return `button ${e.button}`;
}

export function onContextMenu(e: MouseEvent) {
  if (inTextField(e)) return;
  e.preventDefault();
  pokeUi();
  // Onboarding has a menu of one line, which says the menu is not there yet.
  if (onboarding.active) {
    onboarding.menuAt = { x: e.clientX, y: e.clientY };
    return;
  }
  // Only where it was asked for: the menu places itself once it has a size.
  menuLog(`ask: ${contextVia(e)}${overlays.ctxAt ? ' (moves the open menu)' : ''}`);
  overlays.ctxAt = { x: e.clientX, y: e.clientY };
}

export function onVideoDblClick(e: MouseEvent) {
  if (pressDragged || !releasedWherePressed(e)) return;
  // Its two clicks have already done what clicks do or, casting, left one pause pending, which must
  // go through: the cancel below is skipped too.
  if (doubleInForce(windowPrefs.clicks) === 'none') return;
  // Casting, the first click is still pending, and this keeps it from the television.
  clearCastClick();
  void toggleFullscreen();
}

// The axis machinery is `wheel.ts`; here is the timer that ends a gesture on Windows, where nothing
// says the wheel has stopped, and who the result goes to.
const wheel = new WheelGesture();
const speedWheel = new SpeedWheel();
let wheelAxisTimer: ReturnType<typeof setTimeout> | undefined;
const WHEEL_AXIS_RESET_MS = 400;

/// Surfaces that own their wheel: over them it is neither the volume nor a scrub. One list here
/// rather than a stopPropagation on each.
const WHEEL_SURFACES = '.skiprow, .neural-hint, .ctxmenu, .popmenu, .cardmenu, .menu, .settings, .settings-backdrop, .roompanel, .looklive, .overlay, .choose-pop, .pn';

/**
 * Fingers lifted off the trackpad, which macOS reports and Windows does not. The swipe keeps its
 * meaning through its momentum, and the next one picks its own as it begins.
 */
export function resetWheelGesture() {
  wheel.lifted();
  clearTimeout(wheelAxisTimer);
  wheelAxisTimer = setTimeout(() => wheel.idle(), WHEEL_AXIS_RESET_MS);
  speedWheel.reset();
}

/// The wheel over the speed control, or anywhere over the video with the chosen modifier.
function speedWheelAsked(e: WheelEvent): boolean {
  if ((e.target as HTMLElement | null)?.closest('.controls button.speed, .controls .speedpop')) return true;
  return speedModHeld(e, seekSteps.speedMod);
}

/// Read per event: a trackpad and a mouse take turns in one session. Skathi passes WebKit's
/// `webkitDirectionInvertedFromDevice` through on macOS; on Windows it is absent and nothing is
/// turned round. A utility that reverses the deltas leaves the flag as the system set it, which is
/// what the reverse switches are for.
function feelOf(e: WheelEvent): WheelFeel {
  return wheelFeel(systemInverted(e as WheelEvent & { webkitDirectionInvertedFromDevice?: unknown }, IS_MAC), seekSteps.wheelPrefs);
}

/// The event in the shape `wheel.ts` reads. On Windows Skathi hands Shift+wheel over sideways
/// (`unshiftSideways`); a Mac's sideways Shift is the system's and stays. The host's `scrollSource`
/// is good only while the event is being handled.
function wheelInput(e: WheelEvent): WheelInput {
  const { deltaX, deltaY, deltaMode, shiftKey } = e;
  return unshiftSideways({ deltaX, deltaY, deltaMode, shiftKey, source: scrollSource() }, !IS_MAC);
}

/**
 * The wheel over a control means that control, whatever the setting: the seekbar (its hover preview
 * included) seeks, the volume's slider sets the volume. Elsewhere it is the viewer's choice.
 */
function wheelOver(target: EventTarget | null): 'seekbar' | 'volume' | null {
  const el = target as HTMLElement | null;
  if (el?.closest('.seekwrap')) return 'seekbar';
  // In the row, or the popup it becomes in a narrow one.
  if (el?.closest(VOLUME_CONTROL)) return 'volume';
  return null;
}

/// Over the volume's own control the readout is that control's tip, up from the first notch;
/// anywhere else it is the OSD.
function wheelVolume(e: WheelEvent, by: number) {
  if (playback.can.volume && wheelOver(e.target) === 'volume') raiseTip(e.target);
  nudgeVolume(by);
}

/// There is a picture here to zoom.
function canZoom(): boolean {
  return player.hasFile && player.videoW > 0 && !audioScreen.on && playback.can.zoom;
}

/**
 * The wheel while onboarding is up. The demo is not a film, so nothing seeks, zooms or changes
 * speed; with a sound under it the volume is real and changes as over a film. A gesture that would
 * have been a seek or a zoom locks as one and does nothing: the volume in its place would say the
 * choice had not been taken.
 */
function onDemoWheel(e: WheelEvent) {
  e.preventDefault();
  // On the Habits step the wheel is tried: a seek moves the demo's playhead.
  const trying = tryingHabits();
  if ((!demo.sound && !trying) || e.ctrlKey) return;
  clearTimeout(wheelAxisTimer);
  wheelAxisTimer = setTimeout(() => wheel.idle(), WHEEL_AXIS_RESET_MS);
  const mode = wheelModeFor(seekSteps.wheel, wheelOver(e.target), true, false);
  const r = wheel.feed(wheelInput(e), mode, seekSteps.wheelStep, feelOf(e), trying);
  if (!r) return;
  if ('volume' in r) {
    if (demo.sound) wheelVolume(e, r.volume);
  } else if ('seek' in r) tryScrub(r.seek);
}

export function onWheel(e: WheelEvent) {
  if (onboarding.active) return onDemoWheel(e);
  // The mini player's tab past the edge: nothing would show what it changed.
  if (mini.stashed) return e.preventDefault();
  // A swipe that begins over a menu, or as the speed, never reaches `feed`, and its momentum must
  // not be taken for the rest of the one before it.
  if (scrollSource() === 'began') wheel.reset();
  // The start screen is a surface wherever the pointer is: its plates, its toast and the title bar
  // stand outside its `.overlay`.
  const onSurface = chrome.startScreen || !!(e.target as HTMLElement | null)?.closest(WHEEL_SURFACES);
  // Before the zoom: the chosen modifier may include Ctrl.
  if (!onSurface && speedWheelAsked(e)) {
    e.preventDefault();
    if (!player.hasFile || !playback.can.speed) return;
    clearTimeout(wheelAxisTimer);
    wheelAxisTimer = setTimeout(() => speedWheel.reset(), WHEEL_AXIS_RESET_MS);
    const steps = speedWheel.feed(wheelInput(e), feelOf(e));
    for (let i = 0; i < Math.abs(steps); i++) stepSpeed(steps > 0 ? 1 : -1);
    return;
  }
  if (e.ctrlKey) {
    // Ctrl+wheel zooms around the pointer. On a trackpad this is the pinch, whose sign "natural
    // scrolling" does not flip. On macOS a pinch gets here only when it is the zoom's: the host
    // takes it for the window's size otherwise. preventDefault wherever the pointer is.
    e.preventDefault();
    if (player.hasFile && !onSurface && playback.can.zoom) {
      zoomAt(e.clientX, e.clientY, zoomStep(e.deltaY, e.deltaMode));
    }
    return;
  }
  if (onSurface) return;

  // On Windows nothing reports a gesture's end, so a pause in the events stands for one.
  clearTimeout(wheelAxisTimer);
  wheelAxisTimer = setTimeout(() => wheel.idle(), WHEEL_AXIS_RESET_MS);

  // While casting the wheel is the TV's volume, whatever the setting: every landing of a scrub
  // would cost the TV seconds of buffering. So the event is fed as a plain vertical wheel.
  const remote = playback.remote;
  const input = wheelInput(e);
  const over = wheelOver(e.target);
  const zooms = canZoom();
  const r = wheel.feed(
    remote ? { ...input, deltaX: 0, shiftKey: false } : input,
    wheelModeFor(seekSteps.wheel, over, zooms, remote),
    seekSteps.wheelStep,
    feelOf(e),
    player.hasFile && player.duration > 0,
    zooms && over === null && isZoomed(),
    over !== null,
  );
  if (!r) return;
  // While casting, only from a gesture locked before the session began.
  if ('volume' in r) wheelVolume(e, r.volume);
  else if ('seek' in r) {
    if (!remote) scrubBy(r.seek);
  } else if (!zooms) return;
  else if ('zoom' in r) zoomAt(e.clientX, e.clientY, r.zoom);
  else panBy(r.pan.x, r.pan.y);
}

/// One key step of the volume, in percent.
const VOLUME_KEY_STEP = 5;
/// One key step of the subtitle size.
const SUB_SCALE_STEP = 0.1;

/// Every hotkey action, by id. The chord is not passed in: an action that read a modifier would be
/// two under one name, which the editor cannot express. No casting branches either: the verbs route
/// themselves, and what a session cannot carry is refused by `refusedBySession`.
///
/// `held`: a repeat of the key held down.
export function runAction(id: ActionId, held = false) {
  if (refusedBySession(id)) return;
  switch (id) {
    case 'pause': togglePause(); break;
    case 'seek_back': seekBy(-seekSteps.short, false, held); break;
    case 'seek_fwd': seekBy(seekSteps.short, false, held); break;
    case 'seek_back_precise': seekBy(-1, true, held); break;
    case 'seek_fwd_precise': seekBy(1, true, held); break;
    case 'seek_back_10': seekBy(-seekSteps.long, false, held); break;
    case 'seek_fwd_10': seekBy(seekSteps.long, false, held); break;
    case 'seek_start': seekFraction(0); break;
    case 'seek_end': seekFraction(100); break;
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'frame_prev': void stepFrame(-1); break;
    case 'frame_next': void stepFrame(1); break;
    case 'chapter_prev': stepChapter(-1); break;
    case 'chapter_next': stepChapter(1); break;
    case 'playlist_prev': advance(-1); break;
    case 'playlist_next': advance(1); break;
    case 'speed_down': stepSpeed(-1); break;
    case 'speed_up': stepSpeed(1); break;
    case 'speed_reset': setSpeed(1); break;
    case 'speed_hold': keyHold = holdSpeed() ?? keyHold; break;
    case 'loop': cycleLoop(); break;
    case 'ab_loop': cycleAbLoop(); break;
    case 'ab_clear': clearAbLoop(); break;
    case 'volume_up': nudgeVolume(VOLUME_KEY_STEP); break;
    case 'volume_down': nudgeVolume(-VOLUME_KEY_STEP); break;
    case 'mute': toggleMute(); break;
    case 'normalize': toggleLeveling(); break;
    case 'audio_delay_down': nudgeDelayHere('audio', -DELAY_STEP); break;
    case 'audio_delay_up': nudgeDelayHere('audio', DELAY_STEP); break;
    case 'sub_delay_down': nudgeDelayHere('sub', -DELAY_STEP); break;
    case 'sub_delay_up': nudgeDelayHere('sub', DELAY_STEP); break;
    case 'subs_toggle': toggleSubtitles(); break;
    case 'subs_next': cycleSubtitles(1); break;
    case 'subs_prev': cycleSubtitles(-1); break;
    case 'subs2_toggle': toggleSecondSubs(); break;
    case 'sub_scale_up': nudgeSubScale(SUB_SCALE_STEP); break;
    case 'sub_scale_down': nudgeSubScale(-SUB_SCALE_STEP); break;
    case 'fullscreen': void toggleFullscreen(); break;
    case 'mini': if (player.hasFile || mini.on) void toggleMini(); break;
    case 'info': toggleInfo(player.hasFile); break;
    case 'show_time': showTime(); break;
    case 'open_settings': openSettings(); break;
    case 'reset_zoom': resetZoom(); break;
    case 'win_fit': toggleWindowShape(); break;
    case 'picture_menu': togglePictureMenu(); break;
    case 'brightness_down': nudgeAdjust('brightness', -ADJUST_KEY_STEP); break;
    case 'brightness_up': nudgeAdjust('brightness', ADJUST_KEY_STEP); break;
    case 'contrast_down': nudgeAdjust('contrast', -ADJUST_KEY_STEP); break;
    case 'contrast_up': nudgeAdjust('contrast', ADJUST_KEY_STEP); break;
    case 'saturation_down': nudgeAdjust('saturation', -ADJUST_KEY_STEP); break;
    case 'saturation_up': nudgeAdjust('saturation', ADJUST_KEY_STEP); break;
    case 'gamma_down': nudgeAdjust('gamma', -ADJUST_KEY_STEP); break;
    case 'gamma_up': nudgeAdjust('gamma', ADJUST_KEY_STEP); break;
    case 'hue_down': nudgeAdjust('hue', -ADJUST_KEY_STEP); break;
    case 'hue_up': nudgeAdjust('hue', ADJUST_KEY_STEP); break;
    case 'adjust_reset': resetAdjust(); break;
    case 'upscale_cycle': cycleUpscale(); break;
    case 'open_file': void openFileDialog(); break;
    case 'back_to_start': if (player.hasFile) void backToStart(); break;
    case 'quit': closeWindow(); break;
    case 'open_link': void openLinkDialog(); break;
    case 'screenshot': void saveScreenshot(false); break;
    case 'screenshot_subs': void saveScreenshot(true); break;
    case 'copy_frame': void copyScreenshot(); break;
    case 'trash_file': void trashCurrentFile(); break;
  }
}

/// Enter takes whatever is on offer: the skip button while it is up, otherwise the next entry on
/// the end screen. Without an offer it does nothing.
function takeOffer(e: KeyboardEvent) {
  // A focused button or link answers to Enter by itself.
  const focused = document.activeElement;
  if (e.repeat || focused instanceof HTMLButtonElement || focused instanceof HTMLAnchorElement) return;
  // Nor an offer nobody can see.
  if (mini.stashed) return;
  if (endOfFile.hint) {
    e.preventDefault();
    takeSkip();
  } else if (endOfFile.shown && endOfFile.next) {
    e.preventDefault();
    openFromEnd(endOfFile.next);
  }
}

/// The actions a demo with a sound lets through.
const DEMO_SOUND_ACTIONS = new Set<ActionId>(['volume_up', 'volume_down', 'mute']);

export function onKeydown(e: KeyboardEvent) {
  // Another press begins something of its own.
  if (!e.repeat) endKeyScrub();
  // Any key but Enter, which takes it, stops the skip that counts down by itself: the countdown is
  // for a viewer with no hand on the keyboard. Escape does nothing else then; pressed in the
  // settings window it is still theirs.
  const enter = e.code === 'Enter' || e.code === 'NumpadEnter';
  if (!enter && refuseAutoSkip(`a key (${e.code})`) && e.code === 'Escape' && !(overlays.settingsApart && settingsHaveKey())) {
    e.preventDefault();
    pokeUi();
    return;
  }
  // Cmd+comma. The host has "Settings…" with this chord in the app's menu (app_menu.m), and AppKit
  // hands the menu a key equivalent the page did not take: while the item is there
  // (`menuTakesSettings`) the page lets the chord go, or one press would ask twice. Without it the
  // page opens the settings itself. Over onboarding the chord is swallowed.
  if (IS_MAC && chordOf(e) === 'meta+Comma') {
    if (!onboarding.active && menuTakesSettings()) return;
    e.preventDefault();
    if (!e.repeat && !onboarding.active) openSettings();
    return;
  }
  // A key pressed in a text field belongs to the field; one rule here rather than a
  // `stopPropagation` on each input. Escape stays the player's: it unwinds the surface stack.
  if (inTextField(e)) {
    if (e.code === 'Escape') {
      e.preventDefault();
      closeTopmost();
    }
    return;
  }
  // Copy over selected text is the text's copy.
  if (copiesSelection(chordOf(e), IS_MAC, window.getSelection?.())) return;
  // `e.code` is the physical key, so hotkeys work in any keyboard layout.
  const action = actionFor(chordOf(e));
  // Onboarding: a key that paused or seeked would act on nobody's film. Fullscreen is the window's;
  // the volume stays while the demo has a sound; Enter and Escape are the panel's (`panelKey`),
  // Escape after whatever is above it and after fullscreen.
  if (onboarding.active) {
    // On the Habits step the pause key is tried like the click: the demo's own pause, never mpv's.
    const onControl = !!document.activeElement?.matches('.onb-panel button:focus-visible, .onb-panel input:focus-visible');
    if (action?.id === 'pause' && tryingHabits() && habitsPauseKey(e.code, onControl)) {
      e.preventDefault();
      if (!e.repeat) tryPause();
      return;
    }
    if (action?.id === 'fullscreen' || (action && demo.sound && DEMO_SOUND_ACTIONS.has(action.id))) {
      if (e.repeat && action.noRepeat) return;
      e.preventDefault();
      runAction(action.id);
      return;
    }
    const key = panelKey(e.code, !!document.activeElement?.matches('.onb-panel button:focus-visible'));
    if (!key || e.repeat) return;
    e.preventDefault();
    if (key === 'primary') void primaryStep();
    else if (chrome.fullscreen || overlays.overOnboarding) closeTopmost();
    else void finishOnboarding();
    return;
  }
  if (action) {
    if (e.repeat && action.noRepeat) return;
    // A bound chord never gets the engine's default as well.
    e.preventDefault();
    const before = keyHold;
    runAction(action.id, e.repeat);
    if (keyHold !== before) heldChord = chordOf(e);
    // `quiet` is a fact about the action, not the key. The pause key's popup is the viewer's to
    // turn off (`pauseShowsBar`).
    if (!action.quiet && !(action.id === 'pause' && !windowPrefs.pauseShowsBar)) pokeUi();
    return;
  }
  // The reserved families, which have no row in the editor. Through the verb, so a cast session
  // gets the jump.
  if (isDigitJump(e)) {
    seekFraction(Number(e.code.slice(5)) * 10);
    return;
  }
  if (e.code === 'Enter' || e.code === 'NumpadEnter') {
    takeOffer(e);
    return;
  }
  if (e.code === 'Escape') {
    // Consumed, or AppKit answers `cancelOperation:` in a fullscreen window by leaving fullscreen
    // as well. That also keeps the last step ours: `exitFullscreen` is what keeps the page's mirror
    // right.
    e.preventDefault();
    closeTopmost();
    pokeUi();
  }
  // Any other key is not ours and does not raise the controls: a modifier on its own would put the
  // bars over the picture.
}
