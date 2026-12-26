/**
 * The window's size as two custom properties on the root, `--win-w` and `--win-h` (CSS px), in place of viewport
 * units: Skathi parses every rule block with one again and restyles the whole page at each change of the viewport
 * (KNOWN-ISSUES 75; `viewport-units.test.ts` keeps them out).
 *
 * Written at every resize event, but only once, at the release, for a live resize by hand. The settings' window of
 * its own writes the same two on its root (SettingsHost.svelte).
 */

let held = false;

/** Writes the window's size now. */
export function writeWindowSize() {
  const style = document.documentElement.style;
  style.setProperty('--win-w', `${window.innerWidth}px`);
  style.setProperty('--win-h', `${window.innerHeight}px`);
}

/** The first write, and the one listener; called once, before the first paint (shell/start.ts). */
export function startWindowSize() {
  writeWindowSize();
  window.addEventListener('resize', () => {
    if (!held) writeWindowSize();
  });
}

/** A live resize by hand begins (true) or ends (false; the size is written then). */
export function holdWindowSize(on: boolean) {
  held = on;
  if (!on) writeWindowSize();
}
