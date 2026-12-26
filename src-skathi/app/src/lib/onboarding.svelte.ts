/**
 * Onboarding: one panel over the player at its first start, with the player
 * itself as the preview of what is chosen on it (`demo.svelte.ts`). A new step
 * is an entry in `onboarding-steps.ts` and a branch in `Onboarding.svelte`.
 *
 * Each pick is stored as it is made, so leaving, by the button or by skipping,
 * keeps it. The preset `suggest` picks is chosen when `from` is first shown, not
 * before: a run skipped earlier changes nothing. It opens by itself only at a
 * start with no file, until it has been finished.
 */

import { mainWindow } from '$host/window';
import { getProperty } from '$host/mpv';
import { IS_MAC } from '$host/platform';

import { showOsd } from './osd.svelte';
import { showTime } from './playback.svelte';
import { appearance } from './appearance.svelte';
import {
  DEMO,
  demo,
  demoChapterAt,
  demoFailed,
  demoGain,
  demoLoaded,
  demoSeek,
  isDemoSource,
  demoTaken,
  viewerOpens,
  letGo,
  parkDemo,
  pauseDemo,
  restoreShaders,
  startDemo,
  stopDemo,
} from './demo.svelte';
import { AMBIENCE_FILE } from './demo-audio';
import { SUN_DETAIL } from './demo-sun';
import { DEMO_FRAME } from './demo-frame';
import { locale, t } from './i18n.svelte';
import { importV1, lookForVersion1, runImport, unwatchVersion1 } from './import-v1.svelte';
import { detectPlayers, type FoundPlayer } from '$host/players';
import { storedPreset } from './preset-choice';
import { behaviorFromV1, suggest, withoutBehavior, type PresetId } from './presets';
import { choosePreset, dropOverlay, presets, revertOverlay } from './presets.svelte';
import { onboardingHeight } from './onboarding-size';
import { moveStep, stepsFor, type OnboardingStep, ALL_STEPS } from './onboarding-steps';
import { canSetDefault, defaultApp, makeDefault } from './default-app.svelte';
import { overlays } from './overlays.svelte';
import { loadChapters, player, resyncState, startPlayer } from './player.svelte';
import { onSeekHover, seek } from './seek.svelte';
import { backToStart, enterStartScreen, startScreen } from './start-screen.svelte';
import { maybeStartThumbs, stageThumbs, thumbs, unstageThumbs } from './thumbs.svelte';
import { torrent } from './torrent.svelte';
import { restoreUpscale, shaderFile, upscaleForget } from './upscale.svelte';
import { growWindow, ungrowWindow } from './window-prefs.svelte';

const DONE_KEY = 'frameplayer.onboardingDone';
/// The step to open at after the restart an import ends with.
const RESUME_KEY = 'frameplayer.onboardingResume';
/// How strong the halo around the sun is (the shader's `sun_glow`); 0 is the thin corona alone.
const SUN_GLOW = 1.4;
/// Where the sun stands, from the window's middle, in units of the window's height (three quarters of
/// its width when narrower than 4:3): left and low, so the panel covers sky and the control bar lies
/// across the disc's lower limb, which shows the glass bending the picture.
const SUN = `sun_x=-0.166,sun_y=-0.03,sun_r=0.42,sun_detail=1.1,sun_glow=${SUN_GLOW}`;

class Onboarding {
  active = $state(false);
  /// The demo is starting and the window growing, before `active`. The menu bar runs nothing then
  /// either (app-menu.ts), or a window switch would be saved for the real player.
  starting = false;
  /// The testing switch (the host's `FPUI_ONBOARDING=always`): every start without a file opens it.
  always = $state(false);
  /// This run's steps, in order (decided by `startOnboarding`).
  steps = $state<OnboardingStep[]>(stepsFor({ looks: true }));
  index = $state(0);
  /// The seek preview held open over the bar, without a pointer on it.
  previewHeld = $state(false);
  /// Where the menu that answers a right click during onboarding stands (Onboarding.svelte).
  menuAt = $state<{ x: number; y: number } | null>(null);
  /// macOS: the player takes its video types when the last step's button is pressed (`nextStep`),
  /// never by skipping.
  takeVideos = $state(true);
  /// Where the viewer comes from: version 1 (`v1`, this player's preset and the import), or a preset.
  origin = $state<PresetId | 'v1'>('frameplayer');
  /// The other players found on this machine (`$host/players`), read as onboarding opens.
  found = $state<FoundPlayer[]>([]);
  canImport = $state(false);
  /// The `from` step has been shown in this run: its suggestion is not made again.
  originShown = $state(false);
  /// The last step's import is under way (the video types first, then the import): one at a time.
  finishing = $state(false);
  /// The look step shows every choice of the look, not the four that matter most (`form="live"` of
  /// LookChoices); set when the live editor opened the demo (look-live.svelte.ts).
  allLook = $state(false);
  /// The import ended with nothing kept: the last step shows why, and the switches to try again.
  importTrouble = $state(false);

  get step(): OnboardingStep {
    return this.steps[this.index];
  }
  get first(): boolean {
    return this.index === 0;
  }
  get last(): boolean {
    return this.index === this.steps.length - 1;
  }
}

export const onboarding = new Onboarding();

function isDone(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === '1';
  } catch {
    // Storage that cannot be read cannot be written: asking at every start
    // would be worse than never asking.
    return true;
  }
}

/// Each opening and each file that interrupts one: an import that waited across either is stale.
let runs = 0;

function markDone() {
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    // it will be offered again
  }
}

/// It is built around a look the host has to be able to draw.
export function onboardingOffered(): boolean {
  return appearance.host.panel && appearance.caps.panel;
}

export function onboardingDue(hasFile: boolean): boolean {
  if (hasFile || !onboardingOffered()) return false;
  // A set-up that an import restarted in the middle goes on, done before or not.
  return onboarding.always || !isDone() || resumeWaits();
}

/// The mirrors a demo answers for (see `holdsMirror`), and a torrent's buffered band.
function dressBar() {
  player.duration = DEMO.duration;
  player.mediaTitle = DEMO.title;
  player.chapters = DEMO.chapters.map((c) => ({ ...c }));
  player.chapterIndex = 2;
  torrent.buffered = DEMO.buffered.map((b) => [b[0], b[1]] as [number, number]);
}

function undressBar() {
  player.duration = 0;
  player.mediaTitle = null;
  player.chapters = [];
  player.chapterIndex = -1;
  torrent.buffered = [];
}

let holdTimer: ReturnType<typeof setTimeout> | undefined;
/// Where along the seekbar the held preview stands: left of the panel, in a chapter of its own.
const HOLD_AT = 0.46;
/// The pointer is over the demo's seekbar (the shield says so).
let hovering = false;

/// One still for every position: the thumbnail service has nothing to decode from a synthetic
/// source. `stageThumbs` keeps requests from the service, and drops a late answer for the last film.
function dressPreview() {
  if (thumbs.available && thumbs.src === DEMO_FRAME && thumbs.base === DEMO_FRAME) return;
  stageThumbs(DEMO_FRAME);
}

/// Through the seekbar's own hover, so the size, the clamping, the time and the chapter are real.
function previewAt(clientX: number) {
  const wrap = seek.wrapEl;
  if (!wrap) return;
  dressPreview();
  onSeekHover({ currentTarget: wrap, clientX } as unknown as MouseEvent);
}

function placeHeld() {
  const rect = seek.wrapEl?.getBoundingClientRect();
  if (rect) previewAt(rect.left + rect.width * HOLD_AT);
}

/**
 * Hold the seek preview open at a fixed place over the bar, or let it go. A
 * pointer on the bar keeps the preview where the pointer is.
 */
export function holdPreview(on: boolean, forMs = 0) {
  clearTimeout(holdTimer);
  if (!onboarding.active) return;
  onboarding.previewHeld = on;
  if (!on) {
    if (!hovering) seek.hoverTime = null;
    return;
  }
  if (!hovering) placeHeld();
  if (forMs > 0) holdTimer = setTimeout(() => holdPreview(false), forMs);
}

/**
 * The pointer over the demo's seekbar, as the shield reports it; the bar itself
 * never sees the pointer. `pressed` is a drag to the preview (`seek.held`), so
 * the switch for the preview while dragging works here; the next move without a
 * press clears it.
 */
export function hoverPreview(clientX: number, pressed = false) {
  if (!onboarding.active) return;
  hovering = true;
  document.documentElement.setAttribute('data-seek-hover', '');
  previewAt(clientX);
  if (pressed) seek.held = true;
}

/// Back to where a touched choice is holding the preview, if one is.
export function leavePreview() {
  if (!hovering) return;
  hovering = false;
  document.documentElement.removeAttribute('data-seek-hover');
  if (onboarding.active && onboarding.previewHeld) placeHeld();
  else seek.hoverTime = null;
}

/** A press or a drag on the demo's seekbar: only the made-up values move, mpv is asked nothing. */
export function scrubDemo(clientX: number) {
  const rect = seek.wrapEl?.getBoundingClientRect();
  if (!onboarding.active || !demo.on || !rect || rect.width <= 0) return;
  const at = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  player.timePos = demoSeek(at * DEMO.duration);
  player.chapterIndex = demoChapterAt(player.timePos);
}

/// The Habits step is up: the picture behind the panel obeys the click and the wheel as chosen there.
export function tryingHabits(): boolean {
  return onboarding.active && demo.on && onboarding.step === 'habits';
}

/// A pause tried on the Habits step does not outlive it: called whenever the step changes, by any way.
export function leftHabits() {
  if (onboarding.step !== 'habits') void pauseDemo(false);
}

export function tryPause() {
  if (!tryingHabits()) return;
  const on = !demo.paused;
  void pauseDemo(on);
  showOsd(t(on ? 'osd.paused' : 'osd.playing'));
}

export function tryScrub(by: number) {
  if (!tryingHabits()) return;
  player.timePos = demoSeek(player.timePos + by);
  player.chapterIndex = demoChapterAt(player.timePos);
  showTime();
}

function dropPreview() {
  clearTimeout(holdTimer);
  hovering = false;
  document.documentElement.removeAttribute('data-seek-hover');
  onboarding.previewHeld = false;
  seek.hoverTime = null;
  seek.held = false;
  unstageThumbs();
}

// ---- The sound steps back while nobody is looking -------------------------
//
// Behind another app or minimized, the ambience has no visible source and no
// control in reach: after a moment away it fades out by the demo's own gain,
// never by the volume or the mute. A window that cannot be seen also stops the
// demo's clock (the sun is a quarter of a core).

/// A glance at another window is not leaving.
const AWAY_MS = 1500;
const FADE_OUT_MS = 600;
const FADE_BACK_MS = 800;

let presenceOff: (() => void) | undefined;
let awayTimer: ReturnType<typeof setTimeout> | undefined;
let away = false;

async function unseen(): Promise<boolean> {
  const win = mainWindow;
  const [minimized, visible] = await Promise.all([
    win.isMinimized().catch(() => false),
    win.isVisible().catch(() => true),
  ]);
  return minimized || !visible || document.visibilityState === 'hidden';
}

/** Exported for the tests. */
export function presence(here: boolean) {
  clearTimeout(awayTimer);
  if (!onboarding.active) return;
  if (here) {
    if (!away) return;
    away = false;
    void parkDemo(false).then(() => demoGain(1, FADE_BACK_MS));
    return;
  }
  if (away) return;
  awayTimer = setTimeout(() => {
    away = true;
    demoGain(0, FADE_OUT_MS);
    // Once it is silent, and only if there is nothing to see either.
    awayTimer = setTimeout(() => {
      void unseen().then((gone) => {
        if (gone && away && onboarding.active) void parkDemo(true);
      });
    }, FADE_OUT_MS + 300);
  }, AWAY_MS);
}

async function watchPresence() {
  unwatchPresence();
  const win = mainWindow;
  let off: (() => void) | undefined;
  let dropped = false;
  presenceOff = () => {
    dropped = true;
    off?.();
  };
  try {
    off = win.onFocusChanged((focused) => presence(focused));
    if (dropped) return off();
    // A window that opened behind something else starts as away.
    if (!(await win.isFocused())) presence(false);
  } catch {
    // no such events here: the sound simply stays
  }
}

function unwatchPresence() {
  clearTimeout(awayTimer);
  presenceOff?.();
  presenceOff = undefined;
  away = false;
}

/**
 * Asks for a window `by` CSS pixels taller while onboarding is up
 * (`growWindow`: within the screen, never in fullscreen, given back at the end
 * unless the viewer has sized the window meanwhile).
 */
export async function makeRoom(by: number): Promise<boolean> {
  if (!onboarding.active || by <= 0) return false;
  return growWindow(by);
}

/// mpv loaded a file while the demo is up. Answers whether it was the demo's own: with a file of the
/// viewer's on its way only mpv knows which of the two it loaded.
export async function demoFileLoaded(): Promise<boolean> {
  if (!demo.on) return false;
  const path = await getProperty('path', 'string').catch(() => null);
  if (!isDemoSource(path)) {
    // Not waited for: the answer settles this open, and during the hand-over another may begin.
    void yieldToFile(path);
    return false;
  }
  if (demo.on) void demoLoaded();
  return true;
}

/// mpv failed to open something while the demo is up. True when that was the demo's to deal with:
/// the viewer is told nothing then.
export function demoLoadFailed(): boolean {
  if (demoFailed()) return true;
  // The file set-up was left for did not open: `finishOnboarding` had left the demo's end to it.
  if (demo.on && !onboarding.active && !onboarding.starting) void letGo().then((ours) => ours && clearBar());
  return false;
}

export async function startOnboarding(only?: 'import' | 'look'): Promise<boolean> {
  if (onboarding.active) return true;
  if (!onboardingOffered()) return false;
  onboarding.starting = true;
  try {
    return await openOnboarding(only);
  } finally {
    onboarding.starting = false;
  }
}

/// A file of the viewer's on its way takes the demo down once it is shown, or gives up and leaves it.
async function fileShown() {
  for (let i = 0; i < 100 && demoTaken(); i++) await new Promise((done) => setTimeout(done, 30));
}

async function openOnboarding(only?: 'import' | 'look'): Promise<boolean> {
  const opens = viewerOpens();
  // The backdrop is something mpv plays; its set-up also says where the shaders are.
  if (!(await startPlayer())) return false;
  const sun = demo.sun;
  // An absolute path on either system (the measuring switch's `shader=`): a drive letter is one too.
  const shader = /^(?:\/|[a-z]:[\\/])/i.test(sun.shader) ? sun.shader : await shaderFile(sun.shader);
  if (!shader) return false;
  // The clip beside the shaders, and the sun without one should it not open.
  if (sun.clip && !/^(?:\/|[a-z]:[\\/])/i.test(sun.clip)) demo.sun = { ...sun, clip: (await shaderFile(sun.clip)) ?? '' };
  // The look alone is asked for from the start screen: a film shown by now was opened since, and stays.
  if (only === 'look' && player.hasFile && !startScreen.showEmpty) return false;
  if (player.hasFile) {
    await backToStart();
    // mpv's word that the file is gone comes after the command's answer: waited for, or the file
    // just closed would be taken below for one opened meanwhile.
    for (let i = 0; i < 50 && player.hasFile; i++) await new Promise((done) => setTimeout(done, 30));
  }
  // Looked for at every opening, so after an import the card is gone by itself. `only` shows the
  // import step whatever was found.
  const [canImport, found] = await Promise.all([
    lookForVersion1().catch(() => false),
    detectPlayers().catch((): FoundPlayer[] => []),
  ]);
  onboarding.canImport = canImport;
  onboarding.found = found;
  onboarding.originShown = false;
  onboarding.origin = presets.id;
  onboarding.importTrouble = false;
  onboarding.finishing = false;
  onboarding.allLook = only === 'look';
  runs++;
  const ambience = await shaderFile(AMBIENCE_FILE);
  const spare = await shaderFile(SUN_DETAIL);
  // A file opened meanwhile, or on its way: the demo would replace it. Nothing is waited for between here
  // and the demo, which knows of a file by itself once it is on.
  if (player.hasFile || viewerOpens() !== opens) {
    unwatchVersion1();
    return false;
  }
  onboarding.steps = only ? [only] : stepsFor({ looks: appearance.caps.panel });
  onboarding.index = only ? 0 : Math.max(0, onboarding.steps.indexOf(resumeStep() as OnboardingStep));
  if (onboarding.step === 'from') showOrigin();
  dressBar();
  try {
    await startDemo(shader, `${SUN},sun_fps=${sun.fps}${sun.opts ? `,${sun.opts}` : ''}`, ambience, spare);
  } catch (e) {
    console.warn('onboarding: the backdrop did not start:', e);
    unwatchVersion1();
    // The card suggested may have written its values already (`showOrigin`): not kept for a set-up
    // that never opened.
    revertOverlay();
    undressBar();
    return false;
  }
  if (only === 'look') await fileShown();
  // Gone already, and the bar is that file's: see the answer below.
  if (!demo.on) return only !== 'look';
  // mpv's reports from before the demo may have landed in between.
  dressBar();
  dressPreview();
  // Opened over a window already on screen (the settings' action): its height at once, and the panel
  // after it. Gliding, the panel and its buttons traveled with the window's edges. At a start the
  // window has it already (boot.ts).
  await growWindow(onboardingHeight(IS_MAC ? 'macos' : 'windows', locale(), window.devicePixelRatio) - window.innerHeight, false);
  if (only === 'look') await fileShown();
  // A file that arrived meanwhile took the demo down (`yieldToFile`): the set-up counts as opened and
  // is offered again at the next start; the look is asked for over that file (look-live.svelte.ts).
  if (!demo.on) return only !== 'look';
  onboarding.active = true;
  // Only now: a backdrop that did not start must leave the step to come back to.
  takeResume();
  overlays.onboarding = true;
  void watchPresence();
  return true;
}

export async function finishOnboarding() {
  if (!onboarding.active) return;
  // The look alone is not the setup: whoever has not been through it is still asked.
  if (!(onboarding.steps.length === 1 && onboarding.step === 'look')) markDone();
  unwatchPresence();
  unwatchVersion1();
  onboarding.active = false;
  onboarding.menuAt = null;
  overlays.onboarding = false;
  // Left without the import: version 1's preview goes back. After the import's start the overlay is
  // gone already (`finishWithImport`).
  revertOverlay();
  dropPreview();
  void ungrowWindow();
  // The start screen at once, not after mpv has answered the stop.
  enterStartScreen();
  if (!(await stopDemo())) {
    // A file opened meanwhile has the bar and mpv. If its path is still on its way, the path's
    // report hands them over, or `demoLoadFailed`.
    await yieldToFile(await getProperty('path', 'string').catch(() => null));
    return;
  }
  clearBar();
}

function clearBar() {
  undressBar();
  upscaleForget();
}

function goTo(index: number) {
  // An import under way ends in a restart: the step is not left for another one meanwhile.
  if (index === onboarding.index || importV1.busy || onboarding.finishing) return;
  onboarding.index = index;
  onboarding.allLook = false;
  onboarding.importTrouble = false;
  if (onboarding.step === 'from') showOrigin();
  // Held for a choice of the step that is gone.
  if (onboarding.previewHeld) holdPreview(false);
}

/**
 * The `from` step is on screen: the first time in a run, the card `suggest` picks is chosen, unless
 * a preset was chosen before (onboarding opened again from the settings).
 */
function showOrigin() {
  if (onboarding.originShown) return;
  onboarding.originShown = true;
  if (storedPreset() !== 'frameplayer') return;
  chooseOrigin(suggest(onboarding.found, IS_MAC ? 'mac' : 'win', onboarding.canImport));
}

/**
 * A card of the `from` step: a preset, or version 1, which is this player's own preset with version
 * 1's values on top (`behaviorFromV1`), so the Habits step shows what the import will bring.
 */
export function chooseOrigin(origin: PresetId | 'v1') {
  onboarding.origin = origin;
  if (origin !== 'v1') {
    choosePreset(origin);
    return;
  }
  const entries = importV1.data?.entries;
  choosePreset('frameplayer', entries && importV1.picked.settings ? behaviorFromV1(entries) : null);
}

/** Version 1 is chosen and something of it is picked: the last step's button imports. */
export function importChosen(): boolean {
  return onboarding.origin === 'v1' && importV1.ready;
}

/** The last step offers the switch: macOS, an installed copy, and a video type still not the player's. */
export function offersDefaultApp(): boolean {
  return canSetDefault() && !defaultApp.state?.allVideo;
}

/// The step an import's restart comes back to, read once.
function resumeWaits(): boolean {
  try {
    return (ALL_STEPS as readonly string[]).includes(localStorage.getItem(RESUME_KEY) ?? '');
  } catch {
    return false;
  }
}

/** The step to come back at, left in place until `takeResume`. */
function resumeStep(): string | null {
  try {
    return localStorage.getItem(RESUME_KEY);
  } catch {
    return null;
  }
}

function takeResume(): string | null {
  try {
    const step = localStorage.getItem(RESUME_KEY);
    localStorage.removeItem(RESUME_KEY);
    return step;
  } catch {
    return null;
  }
}

/**
 * The import step's primary button. Onboarding comes back at the step after this one, or not at all
 * when it was opened for the import alone.
 */
async function importAndRestart() {
  const next = onboarding.steps[onboarding.index + 1];
  try {
    if (next) localStorage.setItem(RESUME_KEY, next);
  } catch {
    // Onboarding starts at its first step again: longer, not wrong.
  }
  if ((await runImport()) === 'restarting') return;
  // No restart is coming, so nothing is to be resumed: the steps go on from here.
  takeResume();
}

/**
 * The last step's button with version 1 chosen: the video types are taken, then the import keeps what
 * was picked and restarts the player. The set-up is marked done the moment the import is kept
 * (`staged`). `run` binds the press to this opening: a file that interrupted it ends it here. Kept
 * without a restart, it arrives at the next start; nothing kept, the step stays and says why.
 * `withoutBehavior`: version 1 does not take back the Habits step's choices.
 */
async function finishWithImport() {
  if (onboarding.finishing) return;
  onboarding.finishing = true;
  onboarding.importTrouble = false;
  const run = runs;
  if (onboarding.takeVideos && offersDefaultApp()) await makeDefault(false).catch(() => {});
  if (run !== runs || !onboarding.active) {
    onboarding.finishing = false;
    return;
  }
  const result = await runImport({ shape: withoutBehavior, staged: markDone });
  if (result === 'restarting') return;
  onboarding.finishing = false;
  if (result === 'kept') {
    dropOverlay();
    void finishOnboarding();
    return;
  }
  if (run === runs && onboarding.active) onboarding.importTrouble = true;
}

export function importReady(): boolean {
  if (!onboarding.active) return false;
  if (onboarding.step === 'import') return importV1.ready;
  return onboarding.last && onboarding.step === 'done' && importChosen();
}

export function nextStep() {
  if (onboarding.last) {
    // Its switch is on the last step of the whole set-up, not on an import opened alone.
    if (onboarding.step === 'done' && onboarding.takeVideos && offersDefaultApp()) void makeDefault(false);
    void finishOnboarding();
  } else goTo(moveStep(onboarding.steps, onboarding.index, 1));
}

export function prevStep() {
  goTo(moveStep(onboarding.steps, onboarding.index, -1));
}

export function primaryStep() {
  // Nor while version 1's store is read: what the step offers is not known yet.
  if (!onboarding.active || importV1.busy || onboarding.finishing || (onboarding.step === 'import' && importV1.reading)) return;
  if (importReady()) void (onboarding.step === 'import' ? importAndRestart() : finishWithImport());
  else nextStep();
}

/**
 * A real file arrived while the demo was up: the file wins, mpv's own values
 * are read back, and onboarding is not marked finished, so it is offered again.
 */
export async function yieldToFile(path: string | null) {
  if (!demo.on || !path || isDemoSource(path)) return;
  demo.on = false;
  demo.heard = false;
  unwatchPresence();
  unwatchVersion1();
  runs++;
  onboarding.active = false;
  onboarding.menuAt = null;
  overlays.onboarding = false;
  revertOverlay();
  dropPreview();
  // Now, not when mpv reports the real film: `resyncState` keeps a mirror whose property is
  // unavailable, and a network file has no duration for seconds. The position recorder would save
  // the demo's numbers as the new file's.
  undressBar();
  player.timePos = 0;
  // Before the film's own fit looks at the window (in 40 ms): it keeps the area it finds, and that
  // must not be the panel's.
  await ungrowWindow(false);
  await restoreShaders();
  player.mediaTitle = await getProperty('media-title', 'string').catch(() => null);
  await resyncState();
  void loadChapters();
  // The film may have been taken up by the thumbnails already, and letting go of the preview cut it off.
  maybeStartThumbs();
  upscaleForget();
  restoreUpscale();
}
