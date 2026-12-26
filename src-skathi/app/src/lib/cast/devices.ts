/**
 * The device list as the picker draws it: the profile remembered per television, what a renderer
 * takes, a row's kind, its transport and its sentence.
 */

import { t } from '../i18n.svelte';
import { isNetworkSource, player, soundOnly } from '../player.svelte';
import { dlnaSoundCodecs } from './dlna-sound';
import { castMode } from './prefs';
import { cast, type DeviceKind, type TvDevice, type Transport } from './state.svelte';

// ---- Per-device profile ------------------------------------------------------

const PROFILES_KEY = 'frameplayer.tv-devices';

interface DeviceProfile {
  /// 'auto' resolves per file; a pinned transport is the viewer's and survives sessions.
  transport: Transport | 'auto';
  /// To find the profile again when the primary id changes: a renderer's UDN may not survive a
  /// reboot.
  name?: string;
  model?: string;
}

function loadProfiles(): Record<string, DeviceProfile> {
  try {
    return JSON.parse(localStorage.getItem(PROFILES_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function deviceProfile(device: TvDevice): DeviceProfile {
  const all = loadProfiles();
  const direct = all[device.key];
  if (direct) return direct;
  // The id moved: recognized by name and model.
  const byName = Object.values(all).find(
    (p) => p.name === device.name && p.model === device.model,
  );
  return byName ?? { transport: 'auto' };
}

export function setDeviceTransport(device: TvDevice, transport: Transport | 'auto') {
  const all = loadProfiles();
  all[device.key] = { transport, name: device.name, model: device.model };
  localStorage.setItem(PROFILES_KEY, JSON.stringify(all));
  // The picker reads this through a plain function call: the revision makes the rows re-render.
  cast.profileRevision++;
}

/// Containers this device took the URI for and then failed to play. **Not persisted**: a failure is
/// not repeated for every episode of a season, but may be retried in the next run.
export const dlnaRefused = new Set<string>();

export function refusedKey(device: TvDevice, container: string): string {
  return `${device.key}|${container}`;
}

/// A container's MIME as DLNA renderers' Sink lists spell it: per-vendor names of one format.
/// Anything unlisted is not offered to DLNA.
///
/// **This table decides whether a device is offered, `mime_candidates` in
/// `src-skathi/src/dlna/metadata.rs` what goes on the wire. Keep the two in step**: a spelling
/// missing here is a television that quietly reads as incapable.
const DLNA_MIME: Record<string, string[]> = {
  mkv: ['video/x-matroska', 'video/x-mkv', 'video/mkv'],
  mp4: ['video/mp4'],
  m4v: ['video/mp4'],
  mov: ['video/quicktime', 'video/mp4'],
  avi: ['video/avi', 'video/x-msvideo', 'video/x-ms-avi', 'video/msvideo', 'video/x-avi', 'video/divx', 'video/x-divx'],
  // A DivX file is an AVI: a renderer that lists only the AVI names plays it too.
  divx: ['video/divx', 'video/x-divx', 'video/avi', 'video/x-msvideo', 'video/x-ms-avi', 'video/msvideo', 'video/x-avi'],
  ts: ['video/mp2t', 'video/mp2ts', 'video/vnd.dlna.mpeg-tts', 'video/x-mpegts'],
  m2ts: ['video/mp2t', 'video/mp2ts', 'video/vnd.dlna.mpeg-tts', 'video/x-mpegts'],
  mts: ['video/mp2t', 'video/mp2ts', 'video/vnd.dlna.mpeg-tts', 'video/x-mpegts'],
  mpg: ['video/mpeg'],
  mpeg: ['video/mpeg'],
  vob: ['video/mpeg'],
  webm: ['video/webm'],
  wmv: ['video/x-ms-wmv'],
  asf: ['video/x-ms-asf'],
  flv: ['video/x-flv'],
  '3gp': ['video/3gpp'],
  ogv: ['video/ogg'],
};

/// A load the renderer itself refused (`refused:<phase>:<mime>:…`): the phase (`set_uri`, it would
/// not take the URI; `play`, it never started) and the MIME type offered. `null` for any other
/// failure.
export function dlnaRefusal(error: string): { phase: 'set_uri' | 'play'; mime: string } | null {
  const m = /^refused:(set_uri|play):([^:]*):/.exec(error);
  return m ? { phase: m[1] as 'set_uri' | 'play', mime: m[2] } : null;
}

/// A load a newer one replaced before it reached the television: not a failure of the session.
export function loadSuperseded(error: string): boolean {
  return error === 'superseded';
}

export function extensionOf(path: string): string {
  // A URL's query and fragment are not its name; a file's `#` and `?` are (`Film #1.mp4`).
  const bare = /^[a-z][a-z0-9+.-]*:\/\//i.test(path) ? path.split(/[?#]/)[0] : path;
  // The basename first, or a dotted *directory* becomes the extension.
  const name = bare.split(/[/\\]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/// Whether this renderer says it takes the open file as it is.
export function dlnaTakesFile(device: TvDevice, path: string | null): boolean {
  if (!device.dlna || !path) return false;
  return mimeAdvertised(device.dlna.mimes, extensionOf(path)) !== null;
}

/// Files a sound copy was asked for and the host made none of: handed over as they are, and judged
/// under their own container. Keyed by the codecs too: another renderer may lack another.
export const servedAsIs = new Set<string>();

export function asIsKey(path: string, codecs: string[]): string {
  return `${path}\n${[...codecs].sort().join(',')}`;
}

/// The sound codecs of the open film this renderer is given re-encoded (`dlna-sound.ts`): none for
/// one that does not list Matroska, which the copy is.
export function dlnaSoundFor(device: TvDevice): string[] {
  const mimes = device.dlna?.mimes ?? [];
  if (mimeAdvertised(mimes, 'mkv') === null) return [];
  const codecs = dlnaSoundCodecs(player.tracksOf === player.filePath ? player.audioTracks : [], mimes);
  return servedAsIs.has(asIsKey(player.filePath ?? '', codecs)) ? [] : codecs;
}

/// The container a renderer is handed for `path`: Matroska for a sound copy, else its own. What a
/// refusal is filed, worded and offered under.
export function dlnaDeliveryExt(device: TvDevice, path: string | null): string {
  const codecs = dlnaSoundFor(device);
  return codecs.length && !servedAsIs.has(asIsKey(path ?? '', codecs)) ? 'mkv' : extensionOf(path ?? '');
}

/// The renderer's own spelling for this container, or `null` if it lists none.
export function mimeAdvertised(advertised: string[], ext: string): string | null {
  const wanted = DLNA_MIME[ext];
  if (!wanted) return null;
  const have = advertised.map((m) => m.toLowerCase());
  return wanted.find((m) => have.includes(m)) ?? null;
}

export function deviceIsVideoCapable(device: TvDevice): boolean {
  // MIME types are case-insensitive, and some sets shout them.
  if (device.dlna?.mimes.some((m) => m.toLowerCase().startsWith('video/'))) return true;
  // A Nest speaker answers like any Chromecast; only the capability bit says it has no picture.
  // Unknown (found by the sweep) counts as video.
  return !!device.cast && device.cast.video !== false;
}


/// A Cast dongle announces itself under Google's own name; a set with Cast built in, its own model.
const STREAMER_MODEL = /chromecast|google tv/i;

/**
 * A row's icon, only as far as the device itself says: sound only is a speaker, a Chromecast or a
 * Google TV a box, anything else with a picture a screen. A computer running a renderer announces
 * nothing that tells it from a television.
 */
export function deviceKind(device: TvDevice): DeviceKind {
  if (!deviceIsVideoCapable(device)) return 'speaker';
  if (device.cast && STREAMER_MODEL.test(device.cast.model)) return 'box';
  return 'tv';
}

/**
 * Which transport this device will use for the open file. Auto prefers DLNA whenever the renderer
 * declares the container: it reaches the television's own decoder, with no repacking, surround and
 * HEVC intact.
 */
export function transportFor(device: TvDevice, path: string | null): Transport {
  const pinned = deviceProfile(device).transport;
  if (pinned === 'dlna' && device.dlna) return 'dlna';
  if (pinned === 'cast' && device.cast) return 'cast';
  if (!device.cast) return 'dlna';
  if (!device.dlna) return 'cast';
  if (dlnaRefused.has(refusedKey(device, dlnaDeliveryExt(device, path)))) return 'cast';
  return dlnaTakesFile(device, path) && !isNetworkSource(path ?? '') ? 'dlna' : 'cast';
}

/// Whether the viewer's pinned choice cannot be honored this session: said in the row.
export function pinnedUnavailable(device: TvDevice): boolean {
  const pinned = deviceProfile(device).transport;
  return (pinned === 'dlna' && !device.dlna) || (pinned === 'cast' && !device.cast);
}

/** The transport a click on this row would use for the open file. */
export function plannedTransport(device: TvDevice): Transport {
  return transportFor(device, cast.plan?.src ?? player.filePath);
}

/** What the session is doing, as a sentence. */
export function castStateLabel(): string {
  return cast.state === 'connecting'
    ? t('cast.state_connecting')
    : cast.state === 'preparing'
      ? cast.converting
        ? t('cast.state_converting')
        : t('cast.state_preparing')
      : cast.state === 'loading' || cast.state === 'buffering'
        ? t('cast.state_loading')
        : cast.state === 'paused'
          ? t('cast.state_paused')
          : t('cast.state_playing');
}

/// A row's second line, as the parts of it (`Parts`): what a click means for the viewer (a wait,
/// the sound, whether it plays), not protocol names.
export function deviceSummary(device: TvDevice): string[] {
  const path = cast.plan?.src ?? player.filePath;
  // A speaker says so for a film; for a sound file it is a row like any other.
  if (!deviceIsVideoCapable(device) && !soundOnly(player)) return [t('cast.sum_audio_only')];
  // **A row must not pass judgment on what it does not know yet**: a device whose DLNA half has not
  // answered is not one without DLNA. Only where that half could change the answer: a file Cast
  // plays untouched does not wait.
  if (cast.dlnaSweeping && !device.dlna) {
    const settled = !cast.plan?.streaming && cast.plan?.verdict.kind === 'direct';
    if (!settled) return [t('cast.sum_checking')];
  }
  // A torrent still downloading is streamed or refused, never prepared.
  if (cast.plan?.streaming) {
    const ext = cast.plan.container;
    const dlnaTakes = !!device.dlna && mimeAdvertised(device.dlna.mimes, ext) !== null;
    // A Chromecast streams one too, but only a file that needs no repacking.
    const castTakes = !!device.cast && cast.plan.verdict.kind === 'direct';
    return dlnaTakes || castTakes ? [t('cast.sum_stream'), t('cast.sum_stream_as_is')] : [t('cast.sum_stream_wait')];
  }
  const transport = transportFor(device, path);
  if (transport === 'dlna') {
    if (!dlnaTakesFile(device, path)) return [t('cast.sum_dlna_unlisted')];
    // Sound the set may not decode goes as a copy with it re-encoded (`castOverDlna`).
    return dlnaSoundFor(device).length ? [t('cast.sum_prepare'), t('cast.sum_dolby_sound')] : [t('cast.sum_direct')];
  }
  const verdict = cast.plan?.verdict;
  if (verdict?.kind === 'refuse') return [verdict.convert ? t('cast.sum_convert') : t('cast.sum_refuse')];
  // A sound file never goes through the segmenter (`hlsVariant`), whatever the mode.
  if (castMode() === 'hls' && !soundOnly(player)) return [t('cast.sum_hls'), t('cast.sum_hls_sound')];
  return verdict?.kind === 'prepare' ? [t('cast.sum_prepare')] : [t('cast.sum_direct')];
}
