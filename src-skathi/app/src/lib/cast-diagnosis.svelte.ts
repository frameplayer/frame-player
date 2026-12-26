/**
 * The casting device check: the dialog that runs a television through the checks in
 * `diagnoseDevice` and lets the viewer copy the result (`DiagnosisDialog.svelte`).
 */

import { diagnoseDevice, diagnosisText, type CheckLine, type TvDevice } from './cast.svelte';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';

class CastDiagnosis {
  busy = $state<string | null>(null);
  open = $state(false);
  device = $state<TvDevice | null>(null);
  lines = $state<CheckLine[]>([]);
}

export const diag = new CastDiagnosis();

/// The check the dialog shows, by number: an earlier one finishing late touches neither the lines
/// nor the busy mark.
let request = 0;

export async function runDiagnosis(device: TvDevice) {
  const mine = ++request;
  diag.busy = device.key;
  diag.device = device;
  diag.lines = [];
  // The dialog opens at once and fills in: the checks take a couple of seconds against a device in
  // standby.
  diag.open = true;
  try {
    const lines = await diagnoseDevice(device);
    if (mine === request) diag.lines = lines;
  } finally {
    if (mine === request) diag.busy = null;
  }
}

export async function copyDiagnosis(device: TvDevice) {
  try {
    await navigator.clipboard.writeText(diagnosisText(device, diag.lines));
    showOsd(t('cast.diagnose_copied'));
  } catch (e) {
    console.warn('clipboard write failed:', e);
    showOsd(t('cast.diagnose_copy_failed'));
  }
}
