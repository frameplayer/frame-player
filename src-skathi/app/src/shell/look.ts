// The look before the viewer's own is known: the root's attributes for the glass bar, the switches that set
// them for a run (`FPUI_GLASS_*`, `FPUI_ONBOARDING*`), and what the host can draw, handed to
// `appearance.svelte.ts`.
import { mpv } from '$host/native';
import { startAccent } from '$lib/accent.svelte';
import { startBlackGround } from '$lib/black-ground.svelte';
import { startFaces } from '$lib/face.svelte';
import { demoAudioArg } from '$lib/demo-audio';

import { chapterGapArg } from './chapter-gap';
import { startGlassContent } from './glass-content';
import { seekRangesArg } from './seek-ranges';

/** FPUI_GLASS: how the control bar's panel is drawn (Overrides.svelte). */
export function glassMode(): string {
  const g = mpv.glass();
  if (g) document.documentElement.setAttribute('data-glass', g);
  return g;
}

export function applyLook(g: string): void {
  // All three before the first frame.
  startAccent();
  startBlackGround();
  startFaces();
  // FPUI_GLASS_SEEK_RANGES=<fill|fill-always|edge|line> (seek-ranges.ts).
  document.documentElement.setAttribute('data-seek-ranges', seekRangesArg(mpv.glassEnv('FPUI_GLASS_SEEK_RANGES')));
  // FPUI_GLASS_CHAPTER_GAP=<px> (chapter-gap.ts).
  const chapterGap = chapterGapArg(mpv.glassEnv('FPUI_GLASS_CHAPTER_GAP'));
  if (chapterGap) document.documentElement.style.setProperty('--seek-gap', chapterGap);
  // FPUI_GLASS_SHOWN=1: the bar held shown from the start.
  if (mpv.glassEnv('FPUI_GLASS_SHOWN') === '1') document.documentElement.toggleAttribute('data-glass-shown', true);
  // FPUI_GLASS_SHADING=<css>, FPUI_GLASS_ISOLATE, FPUI_GLASS_QUALITY: glass-content.ts.
  const shading = mpv.glassEnv('FPUI_GLASS_SHADING');
  if (shading) console.log(`[glass] shading ${shading}`);
  if (g) startGlassContent(mpv, shading, shading ? 'html[data-glass] .osc, html[data-glass] .osc > .oscplate' : "html[data-glass='slang'] .osc, html[data-glass='slang'] .osc > .oscplate", mpv.glassEnv('FPUI_GLASS_ISOLATE'), mpv.glassEnv('FPUI_GLASS_QUALITY'));
  // FPUI_GLASS_BAR_LAYOUT=symmetric|compact|v1|v1-dark (Overrides.svelte), `v1` unless set. `current` keeps
  // the classic layout under the glass.
  const barLayout = mpv.glassEnv('FPUI_GLASS_BAR_LAYOUT') || (g ? 'v1' : '');
  if (barLayout) document.documentElement.setAttribute('data-bar', barLayout);
  // FPUI_GLASS_TRANSPORT=center|left: where prev/play/next sit in the v1 row.
  document.documentElement.setAttribute('data-transport', mpv.glassEnv('FPUI_GLASS_TRANSPORT') === 'left' ? 'left' : 'center');
  // FPUI_GLASS_CONTROLS=clean: the glass bar's controls without shadows (Overrides.svelte).
  const ctl = mpv.glassEnv('FPUI_GLASS_CONTROLS') || (g ? 'clean45' : '');
  if (ctl) document.documentElement.setAttribute('data-glass-ctl', ctl);
  // From here the look is the page's (appearance.svelte.ts). A host started with the default glass can draw
  // every bar style; a switch that was set outranks the viewer's picks for this run.
  // FPUI_ONBOARDING=always (testing): onboarding at every start without a file, finished or not. A payload
  // built with FP_ONBOARDING=always does the same with no switch set.
  if (mpv.glassEnv('FPUI_ONBOARDING') === 'always' || __FP_ONBOARDING__ === 'always') {
    void import('$lib/onboarding.svelte').then((o) => (o.onboarding.always = true));
  }
  // FPUI_ONBOARDING_AUDIO (demo-audio.ts): unset, the shipped loop plays; `off` is a silent demo; `drone`,
  // `pad` or `deep` one of the synthetic graphs.
  const demoAudioEnv = mpv.glassEnv('FPUI_ONBOARDING_AUDIO');
  if (demoAudioEnv) void import('$lib/demo.svelte').then((d) => (d.demo.audio = demoAudioArg(demoAudioEnv)));
  // FPUI_ONBOARDING_SUN: how finely the demo's backdrop is drawn (demo-sun.ts): a level's name, and for
  // measuring `size=WxH`, `fps=N`, `shader=<file>` and the shader's own options.
  const demoSunEnv = mpv.glassEnv('FPUI_ONBOARDING_SUN');
  if (demoSunEnv) void Promise.all([import('$lib/demo.svelte'), import('$lib/demo-sun')]).then(([d, s]) => (d.demo.sun = s.sunArg(demoSunEnv)));
  const envBar = mpv.glassEnv('FPUI_GLASS_BAR_LAYOUT');
  const envTransport = mpv.glassEnv('FPUI_GLASS_TRANSPORT');
  void import('$lib/appearance.svelte').then((a) =>
    a.setAppearanceHost({
      panel: true,
      env: {
        ...(g === 'slang' ? {} : { glass: g }),
        ...(envBar ? { bar: envBar } : {}),
        ...(envTransport ? { transport: envTransport } : {}),
      },
    }),
  );
}
