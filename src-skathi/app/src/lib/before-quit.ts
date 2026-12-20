/**
 * What has to be said before the player's window goes: a plugin whose film is playing passes its
 * last position on to its server (plugins/playback.svelte.ts). Awaited by every way out the viewer
 * has: the system's request to close the window, the page's own close button, and a macOS quit, which
 * asks no window (Cmd+Q, the Dock's; `onQuitAsked` of `$host/app`).
 *
 * A registry, like `before-close.ts`, so that the window's shell does not import what imports it.
 * Each hook bounds its own wait; a failing one does not hold the window.
 */

const hooks: (() => Promise<void>)[] = [];

export function onBeforeQuit(hook: () => Promise<void>): void {
  hooks.push(hook);
}

let quitting: Promise<void> | null = null;

/** One wait for everybody who asks while it lasts: a second press of the close button does not cut it short. */
export function beforeQuit(): Promise<void> {
  quitting ??= Promise.all(hooks.map((hook) => hook().catch(() => {}))).then(() => void (quitting = null));
  return quitting;
}
