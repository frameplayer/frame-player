/**
 * The dark between two pictures. A file change goes through black: the old frame goes dark *before*
 * mpv is handed the new file, and the dark comes off over the time the window takes to get to its
 * new shape (`MORPH_MS`). Only the picture goes dark, not the bars, the loading plate or the
 * dialogs.
 *
 * **It must not be able to stay down**: every signal that lifts it can be lost. Its ways back:
 *
 * - the picture has its window, or is on its way there (`curtainSettled`);
 * - the file is open and no picture came of it (`NO_PICTURE_MS`);
 * - nothing was heard at all (`CAP_MS`), unless a load is still under way;
 * - the start screen (`liftCurtain`, from the page).
 */

import { windowVideoFade } from '$host/window';

import { IS_MAC } from './platform';
import { player } from './player.svelte';

/// Down. This much is added to every open, so it is just long enough to read as a fade.
export const RAISE_MS = 80;

/// Up, where there is no window morph to take the time from.
export const LIFT_MS = 200;

/// One frame, give or take: the transition starts when the class has been painted once.
const FRAME_MS = 20;

/// Wait for the whole fade even where the dark came at once (`present`), for measuring
/// (`FPUI_GLASS_CURTAIN_WAIT=fade`, dev/open-timing.ts).
let waitWholeFade = false;

export function setCurtainWaitsWholeFade(on: boolean) {
  waitWholeFade = on;
}

/// A file that is open and has shown no picture by now is not waited for in the dark.
export const NO_PICTURE_MS = 700;

/// The last way back: longer than any local file takes to show its first frame, shorter than
/// anybody waits before deciding the player has hung.
export const CAP_MS = 2500;

/// How long `bare` may hold the bars back. A file that never shows a frame (damaged, still
/// downloading) must not leave the window without its controls, the close button included; on a
/// slow file the bars may blink once.
export const BARE_MAX_MS = 1000;

class Curtain {
  /// Down over the picture.
  on = $state(false);
  /// How long the change under way takes.
  ms = $state(0);
  /// The page draws the dark: always but on macOS, and there once the native fade was refused.
  drawn = $state(!IS_MAC);
  /// Came down over no picture, and nothing has been put up over it since: the window will move to
  /// a shape the moment it is known, and what floats waits for that (`chrome.unsteady`), or it
  /// would come up, go and fade back in.
  bare = $state(false);
}

export const curtain = new Curtain();

let undrawTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Put what `on` and `ms` say on the screen, where that is not the component's to do. Answers
 * whether the change runs over `ms` (a fade) or is on the screen at the next frame (a cut).
 *
 * On a Mac the native fade is asked for first; this host has none (`host/unavailable.ts`), and the
 * fill put up after the refusal is a cut: an element that appears gets no transition (KNOWN-ISSUES
 * 111). A failure decides nothing beyond the dark it failed to make.
 */
function present(): Promise<'fade' | 'cut'> {
  if (!IS_MAC) return Promise.resolve('fade');
  clearTimeout(undrawTimer);
  if (curtain.drawn) {
    // The page made this dark and lifts it; the next one is asked of the video view again.
    if (!curtain.on) {
      undrawTimer = setTimeout(() => {
        if (!curtain.on) curtain.drawn = false;
      }, curtain.ms + FRAME_MS);
    }
    return Promise.resolve('fade');
  }
  const dark = curtain.on;
  return windowVideoFade({ to: dark ? 0 : 1, ms: curtain.ms }).then(
    () => 'fade' as const,
    () => {
      if (dark && curtain.on) curtain.drawn = true;
      return 'cut' as const;
    },
  );
}

/// The file the curtain came down for is open. Until it is, a picture that reports itself settled
/// is the *previous* one.
let armed = false;

let capTimer: ReturnType<typeof setTimeout> | undefined;
let pictureTimer: ReturnType<typeof setTimeout> | undefined;
let bareTimer: ReturnType<typeof setTimeout> | undefined;

/// Whether the page has a load under way: that flag is the page's.
let loading: () => boolean = () => false;

export function initCurtain(page: { loading: () => boolean }) {
  loading = page.loading;
  // The picture's opacity is the window's and outlives a reload of the page.
  void present();
}

function pictureShowing(): boolean {
  return player.hasFile && player.sourceTransfer !== null && player.videoW > 0 && player.videoH > 0;
}

function armCap() {
  clearTimeout(capTimer);
  capTimer = setTimeout(() => {
    if (loading()) armCap();
    else liftCurtain();
  }, CAP_MS);
}

/// Down, and how: no picture to cover (`null`), or the way `present` makes the dark.
function lower(): Promise<'fade' | 'cut'> | null {
  const showing = pictureShowing();
  curtain.ms = showing ? RAISE_MS : 0;
  curtain.on = true;
  // Not bare when the loading plate is already standing (a torrent raises it for the magnet
  // resolve): nothing would say "covered" again, and the bars and the plate would stay away until
  // the first frame.
  curtain.bare = !showing && !loading();
  clearTimeout(bareTimer);
  if (curtain.bare) bareTimer = setTimeout(() => (curtain.bare = false), BARE_MAX_MS);
  const how = present();
  return showing ? how : null;
}

/**
 * Bring the dark down ahead of a file change, and answer once it is down. Awaited by whoever is
 * about to hand mpv the next file: a fade still on its way when the new frame arrives covers
 * nothing.
 */
export function raiseCurtain(): Promise<void> {
  armed = false;
  clearTimeout(pictureTimer);
  armCap();
  if (curtain.on) return Promise.resolve();
  const how = lower();
  if (!how) return Promise.resolve();
  return how.then(
    (made) => new Promise((done) => setTimeout(done, (made === 'fade' || waitWholeFade ? RAISE_MS : 0) + FRAME_MS)),
  );
}

/**
 * A file has started that nobody raised the curtain for: the net under `raiseCurtain`, for a change
 * that reaches mpv by a way that is not one of our verbs. Re-arms nothing if the curtain is down
 * already: the order of this event and `file-loaded` is mpv's.
 */
export function curtainFileStarted() {
  if (curtain.on) return;
  armed = false;
  lower();
  armCap();
}

/**
 * A start that opens onboarding, on a Mac: the bars wait for the demo's first picture, or they
 * would be up, gone and back in the first second. The demo's load takes the hold over (`lower`);
 * `CAP_MS` ends it if no load ever comes. Windows has the start's cover (shell/start-cover.ts) over
 * all of this.
 */
export function holdBarsForStart() {
  curtain.bare = true;
  clearTimeout(bareTimer);
  bareTimer = setTimeout(() => (curtain.bare = false), CAP_MS);
}

/// The file is open. From here a settled picture is the new one.
export function curtainFileLoaded() {
  if (!curtain.on) return;
  armed = true;
  clearTimeout(pictureTimer);
  pictureTimer = setTimeout(() => liftCurtain(), NO_PICTURE_MS);
}

/// Something stands over the dark (the loading plate): what comes up next comes up beside it,
/// without waiting for the window.
export function curtainCovered() {
  curtain.bare = false;
}

/// The window's own report: the picture is in its window, or will be in `ms`.
export function curtainSettled(ms: number) {
  if (!curtain.on || !armed) return;
  liftCurtain(Math.max(ms, LIFT_MS));
}

export function liftCurtain(ms = LIFT_MS) {
  clearTimeout(capTimer);
  clearTimeout(pictureTimer);
  armed = false;
  curtain.bare = false;
  if (!curtain.on) return;
  curtain.ms = ms;
  curtain.on = false;
  void present();
}
