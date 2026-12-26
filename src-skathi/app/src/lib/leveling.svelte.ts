/**
 * Volume leveling as a one-gesture toggle: the hotkey, the context menu's row and the control bar's
 * indicator. The filter and its stored state are `applyNormalize`'s (player/filters.ts); here is
 * whether audio is being bitstreamed, when there is no decoded sound for the filter and the toggle
 * has to say so.
 */
import { getProperty } from '$host/mpv';

import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { applyNormalize, player } from './player.svelte';
import { playback } from './playback.svelte';

class Leveling {
  /// `audio-spdif` names at least one codec. Read at start-up and when the settings change that
  /// option.
  bitstream = $state(false);
}

export const leveling = new Leveling();

export async function refreshLeveling() {
  const spdif = await getProperty('audio-spdif', 'string').catch(() => '');
  leveling.bitstream = Boolean(spdif);
}

/// Whether the filter is on and heard. Off while casting (the television decodes its own sound) and
/// while bitstreaming.
export function levelingHeard(): boolean {
  return player.normalize && !leveling.bitstream && playback.can.leveling;
}

export function toggleLeveling() {
  if (leveling.bitstream) {
    showOsd(t('set.normalize'), { sub: t('osd.leveling_spdif') });
    return;
  }
  const on = !player.normalize;
  applyNormalize(on);
  showOsd(t(on ? 'osd.leveling_on' : 'osd.leveling_off'));
}
