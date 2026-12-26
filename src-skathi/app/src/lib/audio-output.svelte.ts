/**
 * A sound offset per output device. A Bluetooth speaker adds a delay that the system reports only
 * in part, and it belongs to the speaker, not to the film, so it is kept per device and in force
 * while that device plays.
 *
 * mpv's one `audio-delay` holds the sum of the file's own delay and this offset. The two are kept
 * apart by the one module that writes it (`tracks.svelte.ts`, through `onDeviceOffset`), so a file
 * never remembers a speaker's lag as its own.
 *
 * With a device chosen in the settings mpv names it (`coreaudio/<UID>`, `wasapi/<id>`); on `auto`
 * it does not say which one plays, so the host watches the system's default (`audio_output.rs`).
 * The id after mpv's prefix is the system's own, so one speaker has one key either way.
 */

import { audioOutputDefault, onAudioOutput } from '$host/system';
import { getProperty } from '$host/mpv';

import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { readList } from './player.svelte';

const OFFSETS_KEY = 'frameplayer.audioOffsets';

/// In seconds. A value past it is a slip of the hotkey rather than a correction.
export const OFFSET_LIMIT = 2;

type Device = { id: string; name: string };
type Record = { name: string; offset: number };

class AudioOutput {
  /// Null when nothing could tell.
  id = $state<string | null>(null);
  /// What the system calls it — the speaker's own name, for the menu.
  name = $state<string | null>(null);
  /// Its offset in seconds; positive delays the sound, like mpv's `audio-delay`.
  offset = $state(0);
}

export const output = new AudioOutput();

let systemDefault: Device | null = null;

function load(): { [id: string]: Record } {
  try {
    return mpvIds(JSON.parse(localStorage.getItem(OFFSETS_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

/// Windows endpoint ids under the form mpv's device list and the host use. An import from version 1
/// can bring the full `{0.0.0.00000000}.{GUID}`; a short key already there wins.
function mpvIds(map: { [id: string]: Record }): { [id: string]: Record } {
  const prefix = '{0.0.0.00000000}.';
  for (const id of Object.keys(map)) {
    if (id.slice(0, prefix.length).toLowerCase() !== prefix) continue;
    const short = id.slice(prefix.length);
    if (!(short in map)) map[short] = map[id];
    delete map[id];
  }
  return map;
}

function save(map: { [id: string]: Record }) {
  try {
    localStorage.setItem(OFFSETS_KEY, JSON.stringify(map));
  } catch {
  }
}

/// Rounded to the 10 ms the player shows, and zero stored as nothing.
function tidy(seconds: number): number {
  const clamped = Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, seconds));
  const rounded = Math.round(clamped * 100) / 100;
  return Math.abs(rounded) < 0.005 ? 0 : rounded;
}

let listener: ((from: number, to: number) => void) | null = null;

/// Told whenever the offset in force changes: another device, or the same one re-dialed. The one
/// writer of `audio-delay` registers here.
export function onDeviceOffset(fn: (from: number, to: number) => void) {
  listener = fn;
}

function adopt(device: Device | null) {
  const before = output.offset;
  output.id = device?.id ?? null;
  output.name = device?.name ?? null;
  output.offset = device ? (load()[device.id]?.offset ?? 0) : 0;
  if (output.offset !== before) listener?.(before, output.offset);
}

/// The id mpv's device name carries after its output's prefix.
function idOf(mpvName: string): string {
  const slash = mpvName.indexOf('/');
  return slash >= 0 ? mpvName.slice(slash + 1) : mpvName;
}

async function chosenDevice(): Promise<Device | null> {
  const chosen = await getProperty('audio-device', 'string').catch(() => null);
  if (!chosen || chosen === 'auto') return null;
  const list = await readList('audio-device-list', async (base) => {
    const name = await getProperty(`${base}/name`, 'string').catch(() => null);
    if (name !== chosen) return null;
    return (await getProperty(`${base}/description`, 'string').catch(() => null))?.trim() || null;
  }).catch(() => []);
  return { id: idOf(chosen), name: list[0] ?? idOf(chosen) };
}

/// Called when the system's default changes and when the settings choose a device.
export async function refreshAudioOutput() {
  adopt((await chosenDevice()) ?? systemDefault);
}

export function setDeviceOffset(seconds: number) {
  if (!output.id || !output.name) return;
  const value = tidy(seconds);
  const map = load();
  if (value === 0) delete map[output.id];
  else map[output.id] = { name: output.name, offset: value };
  save(map);
  const before = output.offset;
  output.offset = value;
  if (value !== before) listener?.(before, value);
}

export function nudgeDeviceOffset(delta: number) {
  if (!output.name) return;
  setDeviceOffset(output.offset + delta);
  showOsd(
    t('osd.device_offset', {
      device: output.name,
      value: (output.offset > 0 ? '+' : '') + output.offset.toFixed(2),
    }),
  );
}

/// Must be called from a component's initialization (it installs an effect).
export function initAudioOutput() {
  $effect(() => {
    const unlisten = onAudioOutput((device) => {
      systemDefault = device;
      void refreshAudioOutput();
    });
    // The watcher may have spoken before the listener was in place.
    void audioOutputDefault()
      .then((device) => {
        if (device && !systemDefault) systemDefault = device;
        return refreshAudioOutput();
      })
      .catch(() => {});
    return () => unlisten();
  });
}
