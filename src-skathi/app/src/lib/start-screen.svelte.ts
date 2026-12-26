/**
 * What is under the interface when there is no picture: the start screen, and the
 * dark fill that stands in for mpv until it paints. The window is transparent, so
 * nothing painted is the desktop. They differ in one case: launching with a file
 * hides the start screen but must keep the fill.
 */

import { command } from '$host/mpv';
import { beforeClose } from './before-close';
import { liftCurtain } from './curtain.svelte';
import { demo } from './demo.svelte';
import { flushPosition, loadRecent, PLUGINS_WAIT_MS } from './history.svelte';
import { abandonOpening, refreshTorrents } from './open.svelte';
import { player } from './player.svelte';
import { pluginsKnown } from './plugins/sources';
import { title } from './title.svelte';
import { releaseTorrent, torrent } from './torrent.svelte';
import { undoStartsOver } from './undo-log';
import { exitMini } from './window-prefs.svelte';

class StartScreen {
  // Debounced: switching files in the playlist blanks `filename` for a moment. A deliberate close goes through
  // `enterStartScreen` at once.
  showEmpty = $state(true);
  emptyTimer: ReturnType<typeof setTimeout> | undefined;

  /// mpv is up and paints its own area; until then a dark fill sits under the UI.
  videoReady = $state(false);

  /// The lists the start screen is laid out from have been read (`readLists`). Its parts are drawn from then on:
  /// with no list it is another layout, and on Windows the window is on screen from the page's first frame.
  /// Never false again.
  listed = $state(false);
}

export const startScreen = new StartScreen();

/// The longest the start screen stays its bare ground for its lists: a file on a drive that is asleep or a
/// share that is gone can take seconds.
const LISTS_WAIT_MS = 1000;

/// Read what the start screen shows. The first time its parts wait for it, the plugins' list too, since each of
/// their sections is a button. A list that could not be read is an empty one. The first read ends with the wait
/// (`boot` shows the window after it), and what comes later fills in by itself.
export async function readLists(): Promise<void> {
  const first = !startScreen.listed;
  const read = Promise.allSettled([loadRecent(), refreshTorrents(), first ? pluginsKnown(PLUGINS_WAIT_MS) : undefined]).then((all) => {
    for (const r of all) if (r.status === 'rejected') console.warn('start screen list:', r.reason);
  });
  if (!first) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise<void>((done) => (timer = setTimeout(done, LISTS_WAIT_MS)))]);
  clearTimeout(timer);
  startScreen.listed = true;
}

/// A film is on screen behind the interface: only then does a picture slider's drag make the sheet or the menu
/// see-through ("peek").
export function filmBehind(): boolean {
  return player.hasFile && !startScreen.showEmpty;
}

/// The start screen is all there is to see (the onboarding's demo is a picture). A fullscreen change then shows
/// its ground while the interface is away (shell/Root.svelte), not the desktop or the last film's frame, and on
/// Windows the window is switched at once (host/fullscreen.ts).
export function startGround(): boolean {
  return startScreen.showEmpty && !demo.on;
}

/// Drops the dark fill. Driven by vo-configured, with playback-restart as the backstop for a lost event. Not by a
/// delay after init(), which resolves before the VO has presented anything. Then a couple of frames for the VO to
/// present: erring long is invisible, erring short is the desktop.
export function armVideoReady() {
  if (startScreen.videoReady) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => setTimeout(() => (startScreen.videoReady = true), 50)),
  );
}

/// Call during a component's initialization: the `$effect` rule in docs/rules/frontend.md.
export function initVideoReady() {
  $effect(() => {
    if (player.voConfigured) armVideoReady();
  });
}

/// Put the picker on screen: debounced from the `filename` handler, immediately from `backToStart`.
export function enterStartScreen() {
  clearTimeout(startScreen.emptyTimer);
  startScreen.showEmpty = true;
  // A corner-sized window is no place for it, and a tab past the screen's edge would hide it.
  void exitMini();
  // Nothing is coming that it could be waiting for.
  liftCurtain(0);
  void readLists();
  title.barTitleText = '';
  title.titleSlide = '';
}

/// Close what is playing and return to the start screen. `stop`, because it empties the playlist too: a queue left
/// behind would have the next episode start itself.
export async function backToStart() {
  // Left for good: there is no film here to go back within, or to go back from.
  undoStartsOver();
  // The picker goes up BEFORE mpv is told to stop, or the chrome stands over a stopped VO. The position is flushed
  // first, so the card carries the moment the file was left at.
  flushPosition();
  // The card's poster is the frame on screen: asked for while the torrent's stream is still up, and waited for (a
  // bounded wait) before `stop` below.
  const closed = beforeClose();
  // The opening indicator comes down on `file-loaded`, so a load abandoned in between has to be ended here: the
  // `end-file` of a `stop` does not reach the failure path.
  abandonOpening();
  // Not left to the `filename === null` handler, whose event a queue overflow may drop, leaving the swarm running.
  if (torrent.info) void releaseTorrent();
  enterStartScreen();
  await closed;
  await command('stop').catch((e) => console.warn('stop failed:', e));
}
