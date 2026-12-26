/**
 * Whether this process is being stopped, and for how long: what mpv cannot know
 * about itself. Frames lost while this stays quiet were blocked in mpv's own
 * threads or the GPU queue; lost with a stall of the same size, nothing in the
 * process was running, which is memory or the scheduler.
 *
 * A timer that measures its own lateness, from a baseline taken anew on every
 * tick, or one late tick would make every later one look late.
 */

import { player } from './player.svelte';

const TICK_MS = 100;

/// How late a tick has to be before it is written down: well above scheduling noise (single-digit
/// milliseconds), below what is heard (CoreAudio's 200 ms soft buffer) or seen (a few frames at 24 fps).
const STALL_MS = 120;

class Stalls {
  /// Null if nothing has stopped this process since the file opened.
  last = $state<{ ms: number; at: number } | null>(null);
  /// The longest one: at or past 200 ms it is long enough to have cost the underrun mpv reports.
  worst = $state(0);
}

export const stalls = new Stalls();

/** Start watching. Called from the page: a `$effect` at a module's top level throws on import. */
export function initStallWatch() {
  $effect(() => {
    // Only once mpv is up: a 100 ms timer on the start screen is ten wakeups a second for nothing.
    if (!player.ready) return;
    let due = performance.now() + TICK_MS;
    const timer = setInterval(() => {
      const now = performance.now();
      const late = now - due;
      due = now + TICK_MS;
      // A hidden window is throttled on purpose, so its lateness says nothing about the machine.
      if (document.hidden || late < STALL_MS) return;
      const ms = Math.round(late);
      stalls.last = { ms, at: Date.now() };
      stalls.worst = Math.max(stalls.worst, ms);
    }, TICK_MS);
    return () => clearInterval(timer);
  });

  // Cleared with the file: opening one costs the main thread a pause of its own.
  $effect(() => {
    void player.filePath;
    stalls.last = null;
    stalls.worst = 0;
  });
}
