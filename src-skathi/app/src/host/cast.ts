// Casting to a television: Google Cast, DLNA and, on a Mac, AirPlay, in the host's `native:cast`; a torrent
// still downloading is served through the torrent session.
//
// A function of a Skathi module holds the page's thread while it runs, so the host only *starts* whatever
// waits on a television or on ffmpeg: the function takes a number and returns at once, and the answer is the
// module's `done` event, `{id, ok, value
// error}` (`job`). Reading state and commanding an open session are plain calls.
import { call } from './calls';
import { signal } from './events';
import { cast } from './native';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  port: number;
  /** The announcement's capability bit for video out; null when found by the unicast sweep. */
  video?: boolean | null;
}

export interface DlnaDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  /** The SSDP `LOCATION`. */
  location: string;
  control_url: string;
  rendering_url: string | null;
  mimes: string[];
}

export type Transport = 'cast' | 'dlna' | 'airplay';

/** As both transports report it (`CastStatus` of cast/mod.rs, `DlnaStatus` of dlna/mod.rs). */
export interface TransportStatus {
  state: string;
  error: string | null;
  time: number;
  /** Cast and DLNA: the last position the television itself gave, where `time` runs on from it. */
  reported?: number;
  /** How long ago, ms; null before the first. A renderer may take seconds to answer. */
  reported_ago?: number | null;
  duration: number;
  volume: number;
  muted: boolean;
  volume_known: boolean;
  volume_fixed: boolean;
  /** Requests the LAN server has answered for the current file. */
  fetches: number;
  device: string | null;
  /** AirPlay only: the address fetching the file, which is the receiver chosen. */
  peer?: string | null;
  /** AirPlay only: that receiver's model, from its own announcement. */
  model?: string | null;
  link?: LinkReading | null;
}

/**
 * The LAN server's traffic for the file it serves (`Reading` of cast/link.rs). The counters grow while `id`
 * stays; `at` is their clock in ms.
 */
export interface LinkReading {
  id: number;
  at: number;
  sent: number;
  /** The file's length, 0 while unknown. */
  size: number;
  /** Time something asked for waited for our side. */
  source_ms: number;
  /** `idle`: nothing asked for. `full`: the television has no room. `net`: at the network's pace. `source`: nothing to send yet. */
  now: 'idle' | 'full' | 'net' | 'source';
  /** TCP's own round trip, ms. */
  rtt: number | null;
  /** Bytes TCP sent again. */
  resent: number;
}

/** From this machine to its router (`Near` of cast/link.rs). `rssi` in dBm, macOS only; `router_ms` null when it does not answer. */
export interface NearLink {
  wifi: boolean | null;
  mbps: number | null;
  rssi: number | null;
  router_ms: number | null;
}

/** One line of the device check: an id the page has words for. */
export interface CheckLine {
  id: string;
  state: 'ok' | 'warn' | 'fail' | 'info' | 'timeout';
  detail: string;
}

// ---- Calls answered by an event.

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
const prepareProgress = signal<number>();
// From a random start: a job begun before a reload (a prepare can run for minutes) answers into the new
// page's numbering, and must not settle its call.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function listen(): void {
  if (listening || !cast) return;
  listening = true;
  cast.on('done', (answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
  cast.on('prepare', (fraction) => prepareProgress.emit(Number(fraction)));
}

/** A call the host answers later. `neutral` is what a host without the module answers. */
function job<R>(id: string, start: (module: NonNullable<typeof cast>, job: number) => void, neutral: unknown = null): Promise<R> {
  return call(id, () => {
    const module = cast;
    if (!module) return neutral as R;
    listen();
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

/** Null for anything that is not a string. */
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const number = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/** `hints`: addresses the viewer's televisions answered at before. */
export function castDiscoverStart(arg: { hints: string[] }): Promise<void> {
  return call('cast.discoverStart', () => cast?.castDiscoverStart((arg.hints ?? []).map(String)));
}
export function castDiscoverStop(): Promise<void> {
  return call('cast.discoverStop', () => cast?.castDiscoverStop());
}
export function castDevices(): Promise<CastDevice[]> {
  return call('cast.devices', () => (cast?.castDevices() ?? []) as CastDevice[]);
}
export function dlnaDiscoverStart(arg: { hints: string[] }): Promise<void> {
  return call('cast.dlnaDiscoverStart', () => cast?.dlnaDiscoverStart((arg.hints ?? []).map(String)));
}
export function dlnaDiscoverStop(): Promise<void> {
  return call('cast.dlnaDiscoverStop', () => cast?.dlnaDiscoverStop());
}
export function dlnaDevices(): Promise<DlnaDevice[]> {
  return call('cast.dlnaDevices', () => (cast?.dlnaDevices() ?? []) as DlnaDevice[]);
}

// ---- The session.

/** The answer says only that it began; `transportStatus` says how it went. */
export function castConnect(arg: { device: unknown }): Promise<void> {
  return call('cast.connect', () => cast?.castConnect(arg.device as CastDevice));
}
export function dlnaConnect(arg: { device: unknown }): Promise<void> {
  return call('cast.dlnaConnect', () => cast?.dlnaConnect(arg.device as DlnaDevice));
}
/**
 * `hidden`: the URL carries the token in place of the name and the receiver is given no title. `hls`: `path`
 * is a rendition's playlist and this its segment format (`ts` or `fmp4`).
 */
export function castLoad(arg: { path: string; position: number; title: string | null; hidden: boolean; hls: string | null }): Promise<void> {
  return job('cast.load', (m, n) => m.castLoad(n, String(arg.path), number(arg.position), text(arg.title), !!arg.hidden, text(arg.hls)));
}
/** A URL the receiver can fetch by itself, which this player does not serve. */
export function castLoadUrl(arg: { url: string; name: string; position: number; title: string | null }): Promise<void> {
  return call('cast.loadUrl', () => cast?.castLoadUrl(String(arg.url), String(arg.name), number(arg.position), text(arg.title)));
}
/** Answers the MIME type the file was sent as (the renderer's own spelling where it lists one). */
export function dlnaLoad(arg: { path: string; position: number; title: string | null; hidden: boolean; subtitle: string | null }): Promise<string | null> {
  return job('cast.dlnaLoad', (m, n) => m.dlnaLoad(n, String(arg.path), number(arg.position), text(arg.title), !!arg.hidden, text(arg.subtitle)));
}
export function dlnaLoadUrl(arg: {
  subtitle: string | null;
  url: string;
  position: number;
  title: string | null;
  duration: number;
  mime: string;
  size: number | null;
}): Promise<void> {
  return job('cast.dlnaLoadUrl', (m, n) =>
    m.dlnaLoadUrl(n, {
      url: String(arg.url),
      mime: String(arg.mime),
      size: typeof arg.size === 'number' ? arg.size : null,
      duration: number(arg.duration),
      position: number(arg.position),
      title: text(arg.title),
      subtitle: text(arg.subtitle),
    }),
  );
}

/**
 * A torrent still downloading, read through the torrent session so that the television's Range requests
 * become piece priority: its URL, for `castLoadUrl` or `dlnaLoadUrl`.
 */
export function castServeTorrent<R>(arg: { infoHash: string; index: number; name: string; deviceIp: string; hidden: boolean }): Promise<R> {
  return job('cast.serveTorrent', (m, n) => m.castServeTorrent(n, String(arg.infoHash), number(arg.index), String(arg.name), String(arg.deviceIp), !!arg.hidden));
}

// ---- Preparing a file for a receiver, and the cache of what was prepared.

/** A sound file's copy (`SoundOut` of cast/prepare.rs). More than two channels get a larger AAC bitrate. */
export interface SoundOut {
  ext: 'm4a' | 'mp3' | 'flac' | 'ogg' | 'wav';
  codec: 'copy' | 'aac' | 'flac' | 'alac';
  channels?: number;
}
function soundArg(sound: SoundOut | null | undefined) {
  return sound ? { ext: sound.ext, codec: sound.codec, channels: number(sound.channels ?? 2) } : null;
}
/** A copy the receiver can play (video copied, audio copied or E-AC-3): its path in the cache. */
export function castPrepare(arg: {
  path: string;
  audioIndex: number;
  transcodeAudio: boolean;
  channels: number;
  hevcTag: boolean;
  duration: number;
  capBytes: number;
  /** A sound file's copy in place of the MP4 with a picture. */
  sound?: SoundOut | null;
}): Promise<string> {
  return job('cast.prepare', (m, n) =>
    m.castPrepare(n, {
      path: String(arg.path),
      audio_index: number(arg.audioIndex),
      transcode_audio: !!arg.transcodeAudio,
      channels: number(arg.channels),
      hevc_tag: !!arg.hevcTag,
      duration: number(arg.duration),
      cap_bytes: number(arg.capBytes),
      sound: soundArg(arg.sound),
    }),
  );
}
/** One track of a tracks copy, as the page describes it (`TrackSource` of cast/prepare.rs). */
export interface TrackSource {
  file: string | null;
  index: number;
  lang: string | null;
  title: string | null;
  transcode?: boolean;
  channels?: number;
}
/**
 * A copy with exactly the tracks asked for (AirPlay's). `probe`: answer from the cache alone, null when the
 * copy is not there.
 */
export function castPrepareTracks(arg: {
  path: string;
  audio: TrackSource[];
  subs: TrackSource[];
  hevcTag: boolean;
  duration: number;
  capBytes: number;
  probe: boolean;
}): Promise<string | null> {
  return job('cast.prepareTracks', (m, n) =>
    m.castPrepareTracks(n, {
      path: String(arg.path),
      audio: arg.audio ?? [],
      subs: arg.subs ?? [],
      hevc_tag: !!arg.hevcTag,
      duration: number(arg.duration),
      cap_bytes: number(arg.capBytes),
      probe: !!arg.probe,
    }),
  );
}
/** A whole HLS rendition: the playlist's path. */
export function castHlsPrepare(arg: { path: string; audioIndex: number; transcodeAudio: boolean; channels: number; fmp4: boolean; duration: number }): Promise<string> {
  return job('cast.hlsPrepare', (m, n) =>
    m.castHlsPrepare(n, {
      path: String(arg.path),
      audio_index: number(arg.audioIndex),
      transcode_audio: !!arg.transcodeAudio,
      channels: number(arg.channels),
      fmp4: !!arg.fmp4,
      duration: number(arg.duration),
    }),
  );
}
// ---- Converting the picture for a television that cannot decode it (cast/convert.rs).

/** `ConvertInfo` of cast/convert.rs. */
export interface ConvertInfo {
  /** The served file: the playlist (Cast) or the growing stream (DLNA). */
  path: string;
  /** FFmpeg's name of the hardware encoder: `h264_videotoolbox`, `h264_nvenc`, … */
  encoder: string;
  target: 'hls' | 'ts';
  /** A DLNA renderer counts its position from here. */
  start: number;
  duration: number;
  width: number;
  height: number;
  /** kbit/s of the picture. */
  bitrate: number;
  /** The sound: copied, encoded (AAC; AC-3 for a DLNA stream begun part-way through an AC-3 or E-AC-3 source), or none. */
  audio: 'copy' | 'aac' | 'ac3' | 'none';
}
export interface ConvertStatus {
  info: ConvertInfo | null;
  /** The encoder's speed, × real time, as ffmpeg reports it. */
  speed: number;
  running: boolean;
}
/** Null when this machine has none. */
export function castConvertEncoder(): Promise<string | null> {
  return job('cast.convertEncoder', (m, n) => m.castConvertEncoder(n), null);
}
/**
 * Answers once the television can be given it. A refusal is an id: `too_large`, `hdr`, `no_encoder`; anything
 * else is ffmpeg's own last line.
 */
export function castConvertStart(arg: { path: string; target: 'hls' | 'ts'; position: number; audioIndex: number }): Promise<ConvertInfo> {
  return job('cast.convertStart', (m, n) =>
    m.castConvertStart(n, { path: String(arg.path), target: arg.target, position: number(arg.position), audio_index: number(arg.audioIndex) }),
  );
}
export function castConvertStatus(): Promise<ConvertStatus | null> {
  return call('cast.convertStatus', () => (cast?.castConvertStatus() ?? null) as ConvertStatus | null);
}
export function castConvertStop(): Promise<void> {
  return call('cast.convertStop', () => cast?.castConvertStop());
}
export function castLoadConverted(arg: { position: number; title: string | null; hidden: boolean }): Promise<void> {
  return job('cast.loadConverted', (m, n) => m.castLoadConverted(n, number(arg.position), text(arg.title), !!arg.hidden));
}
/** Answers the MIME type it went as. */
export function dlnaLoadConverted(arg: { title: string | null; hidden: boolean }): Promise<string | null> {
  return job('cast.dlnaLoadConverted', (m, n) => m.dlnaLoadConverted(n, text(arg.title), !!arg.hidden));
}

/**
 * A DLNA renderer's copy with the sound tracks in `codecs` (FFmpeg's names) re-encoded to AC-3 and the rest
 * copied, in Matroska; null when the file has no such track. Fails with `no_space`.
 */
export function castDlnaSoundCopy(arg: { path: string; codecs: string[]; duration: number; capBytes: number }): Promise<string | null> {
  return job('cast.dlnaSoundCopy', (m, n) =>
    m.castDlnaSoundCopy(n, {
      path: String(arg.path),
      codecs: arg.codecs.map(String),
      duration: number(arg.duration),
      cap_bytes: number(arg.capBytes),
    }),
  );
}

/** Learned without playing anything on it. */
export function castDiagnose(arg: { ip: string; castPort: number | null; dlnaLocation: string | null }): Promise<CheckLine[]> {
  return job('cast.diagnose', (m, n) => m.castDiagnose(n, String(arg.ip), typeof arg.castPort === 'number' ? arg.castPort : null, text(arg.dlnaLocation)), []);
}
export function castPrepareCached(arg: { path: string; audioIndex: number; transcodeAudio: boolean; sound?: SoundOut | null }): Promise<string | null> {
  return call(
    'cast.prepareCached',
    () => cast?.castPrepareCached(String(arg.path), number(arg.audioIndex), !!arg.transcodeAudio, soundArg(arg.sound)) ?? null,
  );
}
/** Its call is rejected with "canceled". */
export function castPrepareCancel(): Promise<void> {
  return call('cast.prepareCancel', () => cast?.castPrepareCancel());
}
/** A private file's copy must not outlive its session. */
export function castForgetPrepared(arg: { path: string }): Promise<void> {
  return call('cast.forgetPrepared', () => cast?.castForgetPrepared(String(arg.path)));
}
/** 0..1. */
export function onCastPrepareProgress(handler: (fraction: number) => void): () => void {
  listen();
  return prepareProgress.on(handler);
}
/** In bytes. */
export function castCacheSize(): Promise<number> {
  return call('cast.cacheSize', () => cast?.castCacheSize() ?? 0);
}
/** But for what a live session is using: the bytes freed. */
export function castClearCache(): Promise<number> {
  return call('cast.clearCache', () => cast?.castClearCache() ?? 0);
}
/** Answers where playback was. */
export function dlnaDisconnect(): Promise<number> {
  return job('cast.dlnaDisconnect', (m, n) => m.dlnaDisconnect(n), 0);
}

export function transportStatus<R = TransportStatus>(transport: Transport): Promise<R> {
  if (transport === 'airplay') return job('cast.status:airplay', (m, n) => m.airplayStatus(n));
  return call(`cast.status:${transport}`, () => (transport === 'dlna' ? cast?.dlnaStatus() : cast?.castStatus()) ?? null) as Promise<R>;
}
/** Asks the router, so the answer may take two seconds. */
export function castNear(): Promise<NearLink | null> {
  return job('cast.near', (m, n) => m.castNear(n), null);
}
export function transportControl(transport: Transport, arg: { action: string; value: number | null }): Promise<void> {
  const value = typeof arg.value === 'number' ? arg.value : null;
  if (transport === 'airplay') return job('cast.control:airplay', (m, n) => m.airplayControl(n, String(arg.action), value));
  // Google Cast's is a message into an open channel; DLNA's is a round trip to the renderer.
  if (transport === 'dlna') return job('cast.control:dlna', (m, n) => m.dlnaControl(n, String(arg.action), value));
  return call('cast.control:cast', () => cast?.castControl(String(arg.action), value));
}
/** Answers where playback was. */
export function transportDisconnect<R = number>(transport: Transport): Promise<R> {
  if (transport === 'airplay') return job('cast.disconnect:airplay', (m, n) => m.airplayDisconnect(n), 0);
  if (transport === 'dlna') return dlnaDisconnect() as Promise<R>;
  return call('cast.disconnect:cast', () => cast?.castDisconnect() ?? 0) as Promise<R>;
}

// ---- AirPlay. The Mac's: on Windows the host detects nothing and refuses a session. Every call is answered
// later: its backend waits for the main thread.

/** On while the cast menu is up: it costs the system a browse. */
export function airplayDetect(arg: { on: boolean }): Promise<void> {
  return job('airplay.detect', (m, n) => m.airplayDetect(n, !!arg.on));
}
/** Whether the system has any receiver to offer. Which ones, nobody can ask. */
export function airplayRoutes(): Promise<boolean> {
  return job('airplay.routes', (m, n) => m.airplayRoutes(n), false);
}
/** `HlsPlan` of airplay_hls.rs. */
export interface AirPlayHlsPlan {
  audio: TrackSource[];
  subs: TrackSource[];
  hevcTag: boolean;
  width: number;
  height: number;
  frameRate: number;
  /** `PQ` or `HLG` for an HDR picture. */
  range: string | null;
  /** A file under a private root: the master names its tracks by language only. */
  hidden: boolean;
}
/** Its session directory, served whole. */
export function airplayHlsPrepare(arg: { path: string; plan: AirPlayHlsPlan; duration: number }): Promise<string> {
  return job('airplay.hlsPrepare', (m, n) => m.airplayHlsPrepare(n, String(arg.path), arg.plan, number(arg.duration)));
}
/** Of the cast button, CSS px: the system's list opens beside it. */
export interface AirPlayAnchor {
  x: number;
  y: number;
  w: number;
  h: number;
}
/**
 * The file served, a player muted beside mpv, and the system's list opened at the anchor. `path` is a file or
 * a rendition's directory.
 */
export function airplayOpen(arg: { path: string; position: number; hidden: boolean; anchor: AirPlayAnchor | null }): Promise<void> {
  return job('airplay.open', (m, n) => m.airplayOpen(n, String(arg.path), number(arg.position), !!arg.hidden, arg.anchor ?? null));
}
/** `fresh`: the item is taken away first (after a refused rendition). */
export function airplayReplace(arg: { path: string; position: number; hidden: boolean; fresh?: boolean }): Promise<void> {
  return job('airplay.replace', (m, n) => m.airplayReplace(n, String(arg.path), number(arg.position), !!arg.hidden, !!arg.fresh));
}
/** Which tracks of a rendition play, by their places in its master; `sub` -1 for none. */
export function airplaySelect(arg: { audio: number; sub: number }): Promise<void> {
  return job('airplay.select', (m, n) => m.airplaySelect(n, number(arg.audio), number(arg.sub, -1)));
}
/**
 * For a check without a receiver (the `airplay:probe` step of the test sequence): the route picker placed at
 * the anchor, never pressed, and taken away again.
 */
export function airplayProbe(anchor: AirPlayAnchor): Promise<Record<string, unknown> | null> {
  return job('airplay.probe', (m, n) => m.airplayProbe(n, anchor));
}
