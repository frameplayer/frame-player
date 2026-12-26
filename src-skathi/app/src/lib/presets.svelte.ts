/**
 * The preset chosen, and what choosing one does (`presets.ts` has the tables and the rules). Its keys are
 * the hotkey table's defaults (`setKeyPreset`); its behavior is written into the stores that own each
 * setting, only where the setting still has the previous preset's value (`switchBehavior`).
 *
 * Onboarding's card for version 1 is this player's own preset with version 1's values on top
 * (`overlay`, `behaviorFromV1`).
 */

import { applyAmplify, player } from './player.svelte';
import { setKeyPreset, hasCustomBindings } from './keys.svelte';
import { storePreset, storedPreset } from './preset-choice';
import { behaviorOf, ownSettings, switchBehavior, type Behavior, type PresetId } from './presets';
import { seekSteps, setSeekStep, setWheelMode } from './seek-steps.svelte';
import { setVideoClicks, windowPrefs } from './window-prefs.svelte';

class Presets {
  id = $state<PresetId>(storedPreset());
  /** Values on top of the preset's for this run of onboarding only (version 1's). */
  overlay = $state<Partial<Behavior> | null>(null);
}

export const presets = new Presets();

export function currentBehavior(): Behavior {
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
export function presetBehavior(): Behavior {
  return { ...behaviorOf(presets.id), ...(presets.overlay ?? {}) };
}

function write(change: Partial<Behavior>) {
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

/** Choose a preset. `overlay` is onboarding's version 1 values, for this run only. */
export function choosePreset(id: PresetId, overlay: Partial<Behavior> | null = null) {
  const to = { ...behaviorOf(id), ...(overlay ?? {}) };
  write(switchBehavior(currentBehavior(), presetBehavior(), to));
  presets.id = id;
  presets.overlay = overlay;
  storePreset(id);
  setKeyPreset(id);
}

/** The settings the viewer has made their own: they differ from the preset's. */
export function changedFromPreset(): (keyof Behavior)[] {
  return ownSettings(currentBehavior(), presetBehavior());
}

export function differsFromPreset(): boolean {
  return changedFromPreset().length > 0 || hasCustomBindings();
}

/** The keys have the editor's own reset. */
export function resetToPreset() {
  const preset = presetBehavior();
  const change: Partial<Behavior> = {};
  for (const key of changedFromPreset()) (change as Record<string, unknown>)[key] = preset[key];
  write(change);
}

/** Onboarding ended without the import: version 1's values go back where they were not changed since. */
export function revertOverlay() {
  if (presets.overlay) choosePreset(presets.id);
}

/** The import is on its way: version 1's values are the viewer's own from now on, not a preset's. */
export function dropOverlay() {
  presets.overlay = null;
}
