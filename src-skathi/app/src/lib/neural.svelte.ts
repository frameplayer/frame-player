/**
 * AnimeJaNai, the networks for animation that are not part of the player
 * (docs/ROADMAP.md, 42): whether they are here, their download, and what the
 * engine says. Whether they are used is `upscale.svelte.ts`'s, which puts the
 * filter in and says why it is doing nothing.
 *
 * **They are the author's and stay his.** The licence forbids commercial use,
 * so the player neither carries nor mirrors them: the panel says whose they
 * are and under what licence before the button, and the host fetches them from
 * his repository.
 */

import { neuralCancel, neuralInfo, neuralInstall, neuralRemove, onNeuralProgress, onNeuralState, type NeuralState } from '$host/neural';

export const NEURAL_AUTHOR = 'the-database';
export const NEURAL_LICENCE = 'CC BY-NC-SA 4.0';
export const NEURAL_PAGE = 'https://github.com/the-database/mpv-AnimeJaNai';

class Neural {
  /// The host has said whether it can run them; asked when mpv is up.
  known = $state(false);
  /// This system and this libmpv can run them.
  supported = $state(false);
  installed = $state(false);
  bytes = $state(0);
  /// Microsoft's DirectML comes with them.
  library = $state(false);
  /// The download's percent, or null with none going.
  progress = $state<number | null>(null);
  /// The last download failed, with why.
  error = $state<string | null>(null);
  /// They are being deleted.
  removing = $state(false);
  /// They could not be deleted, or not all of them.
  undeleted = $state(false);
  /// What the filter in use is doing; null with none in.
  engine = $state<NeuralState | null>(null);
}

export const neural = new Neural();

/// The download's size as it is said.
export function neuralMb(): number {
  return Math.max(1, Math.round(neural.bytes / 1e6));
}

/// Told whenever something here changed what mpv should be given.
let changed: () => void = () => {};
let listening = false;

/// Once mpv is up: before that the host cannot know whether its libmpv has the filter.
export async function initNeural(onChange: () => void) {
  changed = onChange;
  // mpv is made again after a rest on the start screen, and this with it.
  if (!listening) {
    listening = true;
    onNeuralProgress((percent) => {
      if (neural.progress !== null) neural.progress = percent;
    });
    onNeuralState((engine) => {
      neural.engine = engine;
      changed();
    });
  }
  await refresh();
}

async function refresh() {
  const info = await neuralInfo().catch(() => ({ supported: false, installed: false, bytes: 0, library: false }));
  neural.supported = info.supported;
  neural.installed = info.installed;
  neural.bytes = info.bytes;
  neural.library = info.library;
  neural.known = true;
  changed();
}

export async function installNeural() {
  if (neural.progress !== null || neural.installed || neural.removing) return;
  neural.error = null;
  neural.undeleted = false;
  neural.progress = 0;
  try {
    await neuralInstall();
  } catch (e) {
    if (e !== 'cancelled') neural.error = String(e);
  }
  neural.progress = null;
  await refresh();
}

export function cancelNeural() {
  neuralCancel();
}

/// Deletes them. `released` takes the filter out of mpv first, since it reads the files, and says whether it is out.
export async function removeNeural(released: () => Promise<boolean>) {
  // What the last attempt left behind can be deleted without the networks being whole.
  if (neural.removing || neural.progress !== null || !(neural.installed || neural.undeleted)) return;
  neural.removing = true;
  neural.installed = false;
  try {
    const failed = (await released()) ? await neuralRemove() : 'in use';
    neural.undeleted = failed !== null;
    if (failed !== null) console.warn('deleting the networks failed:', failed);
    await refresh();
  } finally {
    neural.removing = false;
  }
}
