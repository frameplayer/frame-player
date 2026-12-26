/**
 * Which graphics card the player draws and decodes on: the row in Settings, Video, on Windows.
 *
 * The choice is the host's (`src/windows/gpu_choice.rs`): it is needed before there is a page, and holds from the
 * next start. Not offered in a window another player opened, whose settings are a copy (`guest.rs`).
 */
import { restartApp } from '$host/app';
import { chooseGraphicsCard, graphicsCards, type GraphicsCards } from '$host/graphics';
import { isGuestWindow } from '$host/new-window';

import { worthChoosing } from './gpu-choice';
import { dropResumeSnapshot } from './history.svelte';
import { t } from './i18n.svelte';
import { latest } from './latest';
import { showOsd } from './osd.svelte';
import { keepPlaceForRestart } from './restart-place';

class Gpu {
  /// Read as the settings open: a card can come and go while the player runs.
  cards = $state<GraphicsCards | null>(null);
  /// A choice is on its way to the disk: a restart now could be on the one before it.
  saving = $state(false);
  restarting = $state(false);
}

export const gpu = new Gpu();

export function gpuOffered(): boolean {
  return !isGuestWindow && worthChoosing(gpu.cards);
}

/// What the host said last is what is shown: a read asked for before a choice does not come over it.
const reads = latest();

/** Not while a choice is being saved: its answer is newer than what a read would find. */
export async function readGpu(): Promise<void> {
  if (!gpu.saving) await read();
}

async function read(): Promise<void> {
  const run = reads.begin();
  try {
    const cards = await graphicsCards();
    if (!run.stale) gpu.cards = cards;
  } catch (e) {
    console.warn('the graphics cards were not read:', e);
  }
}

/// The newest choice not sent yet.
let wanted: { key: string | null } | null = null;

/** A card by its key, or null for Automatic. Quick ones are saved one after another, and the last holds. */
export async function chooseGpu(key: string | null): Promise<void> {
  if (gpu.restarting) return;
  if (!gpu.saving && (gpu.cards?.chosen?.key ?? null) === key) return;
  wanted = { key };
  if (gpu.saving) return;
  gpu.saving = true;
  while (wanted) {
    const next: string | null = wanted.key;
    wanted = null;
    const run = reads.begin();
    try {
      const cards = await chooseGraphicsCard(next);
      if (!run.stale) gpu.cards = cards;
    } catch (e) {
      console.warn('the graphics card was not chosen:', e);
      if (wanted) continue;
      showOsd(t('set.gpu_not_kept'));
      await read();
    }
  }
  gpu.saving = false;
}

/** The player started again on the chosen card, with the open file at its place, as after an update. */
export async function restartForGpu(): Promise<void> {
  if (gpu.saving || gpu.restarting) return;
  gpu.restarting = true;
  try {
    keepPlaceForRestart();
    await restartApp();
  } catch (e) {
    // Do not leave the snapshot behind, or a later ordinary start would open a video by itself.
    dropResumeSnapshot();
    gpu.restarting = false;
    showOsd(t('set.gpu_not_restarted'));
    console.warn('the player did not restart:', e);
  }
}
