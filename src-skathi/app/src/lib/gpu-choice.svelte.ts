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
import { dropResumeSnapshot, saveResumeSnapshot } from './history.svelte';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';

class Gpu {
  /// Read as the settings open: a card can come and go while the player runs.
  cards = $state<GraphicsCards | null>(null);
  restarting = $state(false);
}

export const gpu = new Gpu();

export function gpuOffered(): boolean {
  return !isGuestWindow && worthChoosing(gpu.cards);
}

export async function readGpu(): Promise<void> {
  try {
    gpu.cards = await graphicsCards();
  } catch (e) {
    console.warn('the graphics cards were not read:', e);
  }
}

/** A card by its key, or null for Automatic. */
export async function chooseGpu(key: string | null): Promise<void> {
  if ((gpu.cards?.chosen?.key ?? null) === key) return;
  try {
    gpu.cards = await chooseGraphicsCard(key);
  } catch (e) {
    console.warn('the graphics card was not chosen:', e);
    showOsd(t('set.gpu_not_kept'));
    void readGpu();
  }
}

/** The player started again on the chosen card, with the open file at its place, as after an update. */
export async function restartForGpu(): Promise<void> {
  gpu.restarting = true;
  try {
    saveResumeSnapshot();
    await restartApp();
  } catch (e) {
    // Do not leave the snapshot behind, or a later ordinary start would open a video by itself.
    dropResumeSnapshot();
    gpu.restarting = false;
    showOsd(t('set.gpu_not_restarted'));
    console.warn('the player did not restart:', e);
  }
}
