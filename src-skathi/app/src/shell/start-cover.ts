// The start's cover (Windows), for a start that opens onboarding.
import { mpv, optional } from '$host/native';
import { IS_WINDOWS } from '$host/platform';
import { startCover } from '$host/window';

/// A start with a file given to the process (Windows): the page's base is black until the file is open.
///
/// The page learns of such a file after its first frame, which would show the dark base and then step to the
/// video layer's black (KNOWN-ISSUES 51). The host knows before the page runs (`startedWithFile`), so the root
/// carries `data-start-file` from before the first frame (Overrides.svelte), until the picture is the window's
/// or three seconds have passed (a file that did not open leaves the start screen, whose base is the dark
/// one).
export function installStartBase(): void {
  let withFile = false;
  try {
    withFile = IS_WINDOWS && optional.startedWithFile?.() === true;
  } catch {
    withFile = false;
  }
  if (!withFile) return;
  const root = document.documentElement;
  root.setAttribute('data-start-file', '');
  const t0 = performance.now();
  const tick = () => {
    if (document.querySelector('.player:not(.no-video)') || performance.now() - t0 > 3000) root.removeAttribute('data-start-file');
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function installStartCover(): void {
  // For a start that opens onboarding, whose first second shows the page's parts one after another
  // (KNOWN-ISSUES 48): a black box over the whole page from before its first frame, gone in one step once the
  // page has its onboarding and the host has presented the demo's picture (two presents, then two more frames
  // of the page), or 1.5 s after the page's first frame whatever happened.
  //
  // The glass bar's first draw is drawn over everything, the box too, until the glass has its picture, and it
  // is that draw that builds the glass's pipeline: 1.4 s of this thread. So the bar stays out of sight under
  // the box, and a 4 px element with the bar's own effect (Overrides.svelte `.start-glass`) builds the
  // pipeline in its place.
  //
  // Only a start that is going to open onboarding: this reads what onboarding.svelte.ts decides by, before
  // the page has run. A film has the same element once its picture has settled in the window
  // (chrome.svelte.ts `warmupEffect`). FPUI_GLASS_START_COVER=0: none.
  const presents = (): number => {
    try {
      return optional.picturePresents?.() ?? -1;
    } catch {
      return -1;
    }
  };
  const willOnboard = (): boolean => {
    try {
      if (optional.startedWithFile?.() !== false) return false;
      return mpv.glassEnv('FPUI_ONBOARDING') === 'always' || __FP_ONBOARDING__ === 'always' || localStorage.getItem('frameplayer.onboardingDone') !== '1';
    } catch {
      return false;
    }
  };
  if (IS_WINDOWS && presents() >= 0 && mpv.glassEnv('FPUI_GLASS_START_COVER') !== '0' && willOnboard()) {
    const root = document.documentElement;
    const box = document.createElement('div');
    box.setAttribute('style', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#000;pointer-events:none');
    const glass = document.createElement('div');
    glass.className = 'start-glass';
    glass.setAttribute('style', 'position:fixed;left:0;bottom:0;width:4px;height:4px;pointer-events:none');
    const rule = document.createElement('style');
    rule.textContent = 'html[data-start-cover] .osc { visibility: hidden !important; }';
    document.head?.appendChild(rule);
    (document.body ?? root).append(box, glass);
    root.setAttribute('data-start-cover', '');
    startCover.gone = new Promise<void>((done) => {
      let frames = 0, first = 0, settled = 0;
      const off = (why: string) => {
        root.removeAttribute('data-start-cover');
        box.remove();
        glass.remove();
        rule.remove();
        if (mpv.glassEnv('FPUI_GLASS_START_LOG') === '1') console.log(`[start] ${mpv.glassMs().toFixed(1)} page: cover off (${why}, frame ${frames})`);
        done();
      };
      const tick = () => {
        frames += 1;
        if (frames === 1) first = performance.now();
        const onboarding = root.hasAttribute('data-onboarding');
        if (!onboarding && frames >= 2) return off('no onboarding');
        if (onboarding) {
          if (presents() >= 2) settled += 1;
          if (settled >= 3) return off('picture presented');
          if (performance.now() - first > 1500) return off('1.5 s');
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
}
