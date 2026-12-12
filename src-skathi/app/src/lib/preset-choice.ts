/**
 * The preset chosen (`presets.ts`), as it is stored: a leaf both the hotkey table (whose defaults
 * it is) and `presets.svelte.ts` (which changes it) read, so neither imports the other.
 */
import { isPresetId, type PresetId } from './presets';

export const PRESET_KEY = 'frameplayer.preset';

export function storedPreset(): PresetId {
  try {
    const id = localStorage.getItem(PRESET_KEY);
    return isPresetId(id) ? id : 'frameplayer';
  } catch {
    return 'frameplayer';
  }
}

export function storePreset(id: PresetId) {
  try {
    if (id === 'frameplayer') localStorage.removeItem(PRESET_KEY);
    else localStorage.setItem(PRESET_KEY, id);
  } catch {
    // not critical: the next start comes back with this player's own defaults
  }
}
