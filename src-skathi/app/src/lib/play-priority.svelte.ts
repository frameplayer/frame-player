/**
 * The player's process above other programs while something plays (Windows, Settings → Video).
 *
 * The threads that draw are in the system's multimedia scheduler whatever this says
 * (`src/windows/priority.rs`). This is for the rest, above all FFmpeg's decoding in software, which a
 * build or a render on every core holds up. Off by default: it is taken from what the viewer is
 * waiting for.
 *
 * Sound alone counts, and so does a minimized window: either can stutter. Not on pause, at the end of a
 * file, on the start screen or for a film a television plays.
 */
import { canRaisePriority, raisePriority } from '$host/priority';

import { cast } from './cast.svelte';
import { demo } from './demo.svelte';
import { player } from './player.svelte';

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
  if (!canRaisePriority) return;
  const wanted = $derived(playPriority.raised && player.hasFile && !player.paused && !player.eofReached && !cast.remote && !demo.on);
  $effect(() => raisePriority(wanted));
  $effect(() => () => raisePriority(false));
}
