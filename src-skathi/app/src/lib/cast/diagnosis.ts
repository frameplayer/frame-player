/** The device check: everything the player can learn about a television without playing anything. */

import { castDiagnose } from '$host/cast';

import { t } from '../i18n.svelte';
import { plainLine } from '../parts';
import type { TvDevice } from './state.svelte';

export interface CheckLine {
  /// The label and the explanation are made here: Rust cannot reach the dictionary.
  id: string;
  state: 'ok' | 'warn' | 'fail' | 'info' | 'timeout';
  /// What only Rust knows: addresses, lists, the device's own error text.
  detail: string;
}

/// The label, and the sentence that says what the answer means when there is one.
export function checkLabel(line: CheckLine): string {
  return t(`diag.${line.id}` as Parameters<typeof t>[0]);
}

export function checkNote(line: CheckLine): string {
  const key = `diag.${line.id}_${line.state}`;
  const note = t(key as Parameters<typeof t>[0]);
  // `t` echoes an unknown key: this state needs no sentence.
  return note === key ? '' : note;
}

/**
 * Everything the player can learn about a device without playing anything, for a cast that fails on
 * somebody else's television: whether the network cannot reach it, the receiver refused the file,
 * or the device does not do that at all.
 */
export async function diagnoseDevice(device: TvDevice): Promise<CheckLine[]> {
  // The description URL as discovery found it (SSDP `LOCATION`), never one worked out from the
  // control URL.
  const location = device.dlna?.location || null;
  const lines = await castDiagnose({
    ip: device.ip,
    castPort: device.cast?.port ?? null,
    dlnaLocation: location,
  }).catch((e) => [{ id: 'diagnosis', state: 'fail' as const, detail: String(e) }]);
  // A DLNA row with no LOCATION: the host, given none, would say there is no DLNA at all.
  if (device.dlna && !location) {
    return lines.map((l) => (l.id === 'dlna_absent' ? { id: 'dlna_description', state: 'fail', detail: 'no SSDP LOCATION' } : l));
  }
  return lines;
}

/// The report as one block of text — what actually reaches a bug report.
export function diagnosisText(device: TvDevice, lines: CheckLine[]): string {
  const head = [
    `Frame Player — device check`,
    `${device.name}${device.model && device.model !== device.name ? ` (${device.model})` : ''}`,
    plainLine([device.ip, `transports: ${[device.cast && 'Chromecast', device.dlna && 'DLNA'].filter(Boolean).join(', ')}`]),
    '',
  ];
  return [
    ...head,
    ...lines.map((l) => `[${l.state}] ${l.id}${l.detail ? `: ${l.detail}` : ''}`),
  ].join('\n');
}
