/**
 * The player's process above other programs while something plays (Windows, Settings → Video).
 *
 * The threads that draw are in the system's multimedia scheduler whatever this says
 * (`src/windows/priority.rs`). This is for the rest, above all FFmpeg's decoding in software, which a
 * build or a render on every core holds up. Off by default: it is taken from what the viewer is
 * waiting for.
 *
 * Sound alone counts, and so does a minimized window: either can stutter. Not on pause, at the end of a
 * file, while a stream waits for data, on the start screen or for a film a television plays. Not at all
 * where the viewer's mpv.conf has a `priority` of its own: mpv has set that one.
 */
import { canRaisePriority, raisePriority } from '$host/priority';

import { cast } from './cast.svelte';
import { demo } from './demo.svelte';
import { IS_WINDOWS } from './platform';
import { isUserConfKey, player } from './player.svelte';

/// Whether the switch is in the settings: where the host can do it.
export const playPriorityOffered = IS_WINDOWS && canRaisePriority;

const KEY = 'fp.playPriority';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class PlayPriority {
  raised = $state(stored());
}

export const playPriority = new PlayPriority();

/** The viewer's choice, kept (only when it is not the default). */
export function setPlayPriority(on: boolean): void {
  playPriority.raised = on;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage refused: the choice lasts for this run */
  }
}

/// Started from the page's shell, as the other standing effects are.
export function initPlayPriority() {
  if (!playPriorityOffered) return;
  const wanted = $derived(playPriority.raised && player.hasFile && !player.paused && !player.eofReached && !player.stalled && !cast.remote && !demo.on
      && !isUserConfKey('priority'));
  $effect(() => raisePriority(wanted));
  $effect(() => () => raisePriority(false));
}
