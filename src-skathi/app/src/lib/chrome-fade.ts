/**
 * How fast the controls and the title bar fade in and out: the viewer's choice, one for the window
 * and one for the mini player, whose controls cover a third of a small picture and are raised by
 * every pass of the pointer. `off` is no animation at all, in one frame.
 *
 * Pure: `chrome.svelte.ts` reads the choice into `chrome.fadeMs`, the page writes `chromeFadeCss`
 * as `--chrome-fade`, and `faded` takes a surface off the page `fadeOffMs` after it starts to go.
 */

export type ChromeFade = 'off' | 'fast' | 'normal' | 'slow';
export const CHROME_FADE_CHOICES: readonly ChromeFade[] = ['off', 'fast', 'normal', 'slow'];

export const CHROME_FADE_MS: Readonly<Record<ChromeFade, number>> = {
  off: 0,
  fast: 120,
  normal: 250,
  slow: 400,
};

export const DEFAULT_CHROME_FADE: ChromeFade = 'normal';
export const DEFAULT_MINI_FADE: ChromeFade = 'fast';

export function readFade(saved: unknown, fallback: ChromeFade): ChromeFade {
  return CHROME_FADE_CHOICES.find((c) => c === saved) ?? fallback;
}

export function fadeFor(mini: boolean, fade: ChromeFade, miniFade: ChromeFade): number {
  return CHROME_FADE_MS[mini ? miniFade : fade];
}

/// While the window's frame changes under the bars they leave this fast (`chrome.unsteady`), unless
/// the choice is faster still.
export const UNSTEADY_MS = 50;

/**
 * `--chrome-fade`: no fade while the window changes into the mini player or back
 * (`chrome.instant`), a short one while its frame moves (`chrome.unsteady`), the viewer's
 * otherwise.
 */
export function chromeFadeCss(s: { unsteady: boolean; instant: boolean; ms: number }): string {
  if (s.instant) return '0s';
  if (s.unsteady) return `${Math.min(UNSTEADY_MS, s.ms)}ms`;
  return `${s.ms}ms`;
}

/// So that the switch lands after the fade's last frame rather than on it (`faded.svelte.ts`).
const OFF_AFTER_MS = 50;

export function fadeOffMs(ms: number): number {
  return ms + OFF_AFTER_MS;
}
