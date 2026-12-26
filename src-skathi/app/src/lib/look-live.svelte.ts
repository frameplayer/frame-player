/**
 * The look's live editor: every choice of the look in a panel over the player itself, so each is seen
 * where it is made (issue 417). Over the film that is open when there is one (LookLive.svelte), and over
 * the setup's demo when there is not, where the panel is onboarding's own (`onboarding.allLook`).
 *
 * "As it was" gives back the look the editor was opened with, whole: `lookNow` is that look, taken as it
 * opens, and what makes it up is the list below, so a choice added to the editor is added there.
 */
import { accent, restoreAccent } from './accent.svelte';
import { appearance, restoreAppearance } from './appearance.svelte';
import { barIcons, setBarIcons } from './bar-icons.svelte';
import { viewerOpens } from './demo.svelte';
import { glassRim, setGlassRimTint } from './glass-rim.svelte';
import { onboarding, onboardingOffered, startOnboarding } from './onboarding.svelte';
import { overlays } from './overlays.svelte';
import { player } from './player.svelte';
import { onSeekHover, seek } from './seek.svelte';
import { seekbarLook, setPreviewText, setSeekbarThickness, timeReadout, toggleRemaining } from './seekbar.svelte';
import { startScreen } from './start-screen.svelte';
import { setTitleAlign, titleAlign } from './title-align.svelte';
import { exitMini, mini } from './window-prefs.svelte';
import { setRounding, setWindowButtons, windowLook } from './window-look.svelte';

export function lookNow() {
  return {
    picks: appearance.picks,
    accent: accent.pick,
    rounding: windowLook.rounding,
    buttons: windowLook.buttons,
    titleAlign: titleAlign.side,
    icons: barIcons.style,
    rim: glassRim.tinted,
    thickness: seekbarLook.thickness,
    remaining: timeReadout.remaining,
    previewText: seekbarLook.previewText,
  };
}
export type LookNow = ReturnType<typeof lookNow>;

/** Whether two looks are one: the order of the picks counts, since it says which gives way. */
export const sameLook = (a: LookNow, b: LookNow) => JSON.stringify(a) === JSON.stringify(b);

export function restoreLook(l: LookNow) {
  restoreAppearance(l.picks);
  restoreAccent(l.accent);
  setRounding(l.rounding);
  setWindowButtons(l.buttons);
  // Not written where it is the same: another window may have chosen since.
  if (titleAlign.side !== l.titleAlign) setTitleAlign(l.titleAlign);
  setBarIcons(l.icons);
  setGlassRimTint(l.rim);
  setSeekbarThickness(l.thickness);
  setPreviewText(l.previewText);
  if (timeReadout.remaining !== l.remaining) toggleRemaining();
}

/** Open it: over the film, or over the demo with none open. */
export async function openLookLive() {
  if (onboarding.active || onboarding.starting || !onboardingOffered()) return;
  if (!player.hasFile || startScreen.showEmpty) {
    const opens = viewerOpens();
    if (await startOnboarding('look')) return;
    // Refused for a film opened while it started: the look is then set over that film, once it is shown.
    const shown = () => player.hasFile && !startScreen.showEmpty;
    for (let i = 0; i < 100 && !shown() && viewerOpens() !== opens; i++) await new Promise((done) => setTimeout(done, 30));
    if (!shown()) return;
  }
  // Its bar is the small one, and nothing else of the look is in that window.
  if (mini.on) await exitMini();
  // Both stand at the right.
  overlays.room = false;
  overlays.menu = null;
  overlays.look = true;
}

/// How long the seek preview stays up after its choice was touched.
const PREVIEW_MS = 5000;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

/** The film's own seek preview, held for a moment where the panel does not cover it. */
export function showSeekPreview() {
  const rect = seek.wrapEl?.getBoundingClientRect();
  if (!seek.wrapEl || !rect) return;
  onSeekHover({ currentTarget: seek.wrapEl, clientX: rect.left + rect.width * 0.4 } as unknown as MouseEvent);
  clearTimeout(previewTimer);
  previewTimer = setTimeout(dropSeekPreview, PREVIEW_MS);
}

export function dropSeekPreview() {
  if (previewTimer === undefined) return;
  clearTimeout(previewTimer);
  previewTimer = undefined;
  // The viewer's own pointer may have taken it over meanwhile.
  if (!seek.dragging && !seek.wrapEl?.matches(':hover')) seek.hoverTime = null;
}
