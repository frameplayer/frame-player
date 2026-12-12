/**
 * The preset chosen, and what choosing one does (`presets.ts` has the tables and the rules).
 *
 * The preset is stored as its id (`preset-choice.ts`); its keys are the hotkey table's defaults
 * (`setKeyPreset`); its behaviour is written into the stores that own each setting — the clicks in
 * `windowPrefs`, the wheel and the steps in `seekSteps`, the ceiling through `applyAmplify` — but
 * only where the setting still has the previous preset's value, so what the viewer chose by hand
 * stays (`switchBehaviour`).
 *
 * Onboarding's card for version 1 is this player's own preset with version 1's values on top
 * (`overlay`, `behaviourFromV1`): the Habits step after it shows what the import will bring, and a
 * card chosen after it takes them back where they were not changed.
 */

import { applyAmplify, player } from './player.svelte';
import { setKeyPreset, hasCustomBindings } from './keys.svelte';
import { storePreset, storedPreset } from './preset-choice';
import { behaviourOf, ownSettings, switchBehaviour, type Behaviour, type PresetId } from './presets';
import { seekSteps, setSeekStep, setWheelMode } from './seek-steps.svelte';
import { setVideoClicks, windowPrefs } from './window-prefs.svelte';

class Presets {
  id = $state<PresetId>(storedPreset());
  /** Values on top of the preset's for this run of onboarding only (version 1's). */
  overlay = $state<Partial<Behaviour> | null>(null);
}

export const presets = new Presets();

/** The settings a preset sets, as they are now. */
export function currentBehaviour(): Behaviour {
  return {
    clickOne: windowPrefs.clicks.one,
    clickTwo: windowPrefs.clicks.two,
    wheel: seekSteps.wheel,
    short: seekSteps.short,
    long: seekSteps.long,
    amplify: player.amplify,
  };
}

/** What the chosen preset (with its overlay) sets them to. */
export function presetBehaviour(): Behaviour {
  return { ...behaviourOf(presets.id), ...(presets.overlay ?? {}) };
}

function write(change: Partial<Behaviour>) {
  if (change.clickOne !== undefined || change.clickTwo !== undefined) {
    setVideoClicks({
      ...(change.clickOne !== undefined ? { one: change.clickOne } : {}),
      ...(change.clickTwo !== undefined ? { two: change.clickTwo } : {}),
    });
  }
  if (change.wheel !== undefined) setWheelMode(change.wheel);
  if (change.short !== undefined) setSeekStep('short', change.short);
  if (change.long !== undefined) setSeekStep('long', change.long);
  if (change.amplify !== undefined) applyAmplify(change.amplify);
}

/**
 * Choose a preset: its keys become the defaults, and each setting that still has the previous
 * preset's value takes this one's. `overlay` is onboarding's version 1 values, for this run only.
 */
export function choosePreset(id: PresetId, overlay: Partial<Behaviour> | null = null) {
  const to = { ...behaviourOf(id), ...(overlay ?? {}) };
  write(switchBehaviour(currentBehaviour(), presetBehaviour(), to));
  presets.id = id;
  presets.overlay = overlay;
  storePreset(id);
  setKeyPreset(id);
}

/** The settings the viewer has made their own: they differ from the preset's. */
export function changedFromPreset(): (keyof Behaviour)[] {
  return ownSettings(currentBehaviour(), presetBehaviour());
}

/** Whether anything at all differs from the preset: a setting, or a key. */
export function differsFromPreset(): boolean {
  return changedFromPreset().length > 0 || hasCustomBindings();
}

/** Every setting a preset sets back to the preset's value. The keys are the editor's own reset. */
export function resetToPreset() {
  const preset = presetBehaviour();
  const change: Partial<Behaviour> = {};
  for (const key of changedFromPreset()) (change as Record<string, unknown>)[key] = preset[key];
  write(change);
}

/**
 * Onboarding ended without the import: version 1's values go back to the preset's where they were
 * not changed since (the viewer's own changes stay), and the overlay with them.
 */
export function revertOverlay() {
  if (presets.overlay) choosePreset(presets.id);
}

/** The import is on its way: version 1's values are the viewer's own from now on, not a preset's. */
export function dropOverlay() {
  presets.overlay = null;
}
