/**
 * The reminder over the film that AnimeJaNai is chosen and not here: whoever
 * closes the picture panel before the download has begun would otherwise watch
 * the fast model for good and think it is the best one.
 *
 * Once for a film, for a while, and never over an open menu, which has the
 * card. Its button downloads without opening anything, and what comes of it is
 * said in the same place.
 */

import { installNeural, neural } from './neural.svelte';
import { chrome } from './chrome.svelte';
import { endOfFile } from './endscreen.svelte';
import { overlays } from './overlays.svelte';
import { player } from './player.svelte';
import { skipNotice } from './skip-notice.svelte';
import { upscale } from './upscale.svelte';
import { mini } from './window-prefs.svelte';

export type NeuralSays = 'missing' | 'loading' | 'done' | 'failed';

const STAYS_MS = 10_000;
const DONE_MS = 3_000;

class NeuralHint {
  says = $state<NeuralSays | null>(null);
}

export const neuralHint = new NeuralHint();

/// The films it was said for, this run.
const said = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

function say(what: NeuralSays | null, ms?: number) {
  clearTimeout(timer);
  neuralHint.says = what;
  if (ms) timer = setTimeout(() => (neuralHint.says = null), ms);
}

/// Its place is taken, or there is none: "skip intro" and what it says stand there, the end screen covers it.
export function neuralHintCovered(): boolean {
  return !!endOfFile.hint || endOfFile.shown || !!skipNotice.on || !!mini.stashed;
}

/// Whether there is something to remind of now.
export function neuralHintDue(path: string | null, menuOpen: boolean): boolean {
  return (
    !!path &&
    player.hasFile &&
    !menuOpen &&
    upscale.neuralChosen &&
    neural.known &&
    !neural.installed &&
    !neural.removing &&
    neural.progress === null &&
    !said.has(path)
  );
}

/// Look again; called by the page whenever one of those changes.
export function neuralHintLook(path: string | null, menuOpen: boolean, covered = false) {
  if (covered) {
    // Not seen, so not said: it comes once the place is free.
    if (neuralHint.says === 'missing') {
      if (path) said.delete(path);
      say(null);
    }
    return;
  }
  if (neuralHintDue(path, menuOpen)) {
    said.add(path!);
    say('missing', STAYS_MS);
  } else if (neuralHint.says === 'missing' && (menuOpen || !player.hasFile || !upscale.neuralChosen || neural.progress !== null || neural.installed)) {
    // Another model, or the download begun in the panel: nothing to remind of.
    say(null);
  }
}

export async function neuralHintGet() {
  say('loading');
  await installNeural();
  if (neuralHint.says !== 'loading') return;
  // Another choice made meanwhile: it is here, and not on.
  if (neural.installed) say(upscale.neuralChosen ? 'done' : null, DONE_MS);
  // Cancelled in the panel is no failure.
  else if (neural.error) say('failed', STAYS_MS);
  else say(null);
}

/// Started by the page; returns the stop.
export function initNeuralHint(): () => void {
  return $effect.root(() => {
    $effect(() => neuralHintLook(player.filePath, chrome.overlayOpen || overlays.ctxAt !== null, neuralHintCovered()));
  });
}
