/**
 * The shared state of casting: the types, the reactive `cast` mirror the components and `playback`
 * read, and the session's own bookkeeping, which several modules beside this one write.
 */

import type { ConvertInfo, LinkReading } from '$host/cast';

import type { PictureKind } from '../airplay-choice';
import type { ConvertSignature } from './convert-memory';
import type { SoundShape } from './sound';
import type { Track } from '../player.svelte';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  port: number;
  /// The announcement's capability bit for video out; null when the unicast sweep found the device.
  video?: boolean | null;
}

export interface DlnaDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  /// The SSDP `LOCATION` the description was read from, which the device check reads again:
  /// `control_url` does not say where it is.
  location: string;
  control_url: string;
  rendering_url: string | null;
  /// What the renderer said it accepts (`ConnectionManager::GetProtocolInfo`).
  mimes: string[];
}

/// `airplay` is macOS only and is not a half of any row: the system chooses the receiver from its
/// own list (docs/airplay.md).
export type Transport = 'cast' | 'dlna' | 'airplay';

/// One load of one file in mpv, as a start fixed it before its first wait: the path, the frame
/// stepper's load token, and the count of `file-loaded` (the same path opened again moves it).
export interface Admitted {
  path: string | null;
  load: number;
  loads: number;
}

/**
 * One television, however many ways there are to reach it. Its Cast id and its renderer's UDN have
 * nothing in common, so the two are merged by address. The remembered profile is not keyed by it,
 * since an address is a DHCP lease: it is filed under the most stable id, with name and model as a
 * fallback.
 */
export interface TvDevice {
  key: string;
  name: string;
  model: string;
  ip: string;
  cast?: CastDevice;
  dlna?: DlnaDevice;
  /// The AirPlay row: the system's list chooses the television.
  airplay?: true;
}

/// The device a session over AirPlay belongs to: the system's route, which outlives a change of
/// file.
export const AIRPLAY_DEVICE: TvDevice = { key: 'airplay', name: 'AirPlay', model: '', ip: '', airplay: true };

/// Where the AirPlay row is on the page, so the system's list opens beside it.
export interface Anchor {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CastStatusMsg {
  state: string;
  error: string | null;
  time: number;
  /// Cast and DLNA: the last position the television itself gave.
  reported?: number;
  /// How long ago, ms; null before the first.
  reported_ago?: number | null;
  duration: number;
  volume: number;
  muted: boolean;
  volume_known: boolean;
  volume_fixed: boolean;
  fetches: number;
  device: string | null;
  /// AirPlay only: the address fetching the file, i.e. the receiver chosen.
  peer?: string | null;
  /// AirPlay only: that receiver's `model`, from its own announcement.
  model?: string | null;
  link?: LinkReading | null;
}

export type DeviceKind = 'tv' | 'box' | 'speaker';

export type CastVerdict =
  | { kind: 'direct'; transcodeAudio: boolean }
  /// `sound`: a sound file, copied or re-encoded into a container of its own (`sound.ts`). `track`:
  /// the one the plan was made for, which the viewer may have changed since.
  | { kind: 'prepare'; transcodeAudio: boolean; sound?: SoundShape; track?: Track | null }
  /// `convert`: the picture can be converted for the television (`conversion.ts`), so that is
  /// offered.
  | { kind: 'refuse'; reason: string; convert?: boolean };

/// The conversion offered and not yet answered: the device, why, and the shape it would go in.
export interface ConvertOffer {
  device: TvDevice;
  reason: string;
  target: 'hls' | 'ts';
  /// The file it was offered for: a yes after the player moved to another file converts nothing.
  path: string;
  /// What made it necessary, which a "don't ask again" remembers (`convert-memory.ts`).
  signature: ConvertSignature;
}

class Cast {
  devices = $state<CastDevice[]>([]);
  dlnaDevices = $state<DlnaDevice[]>([]);
  discovering = $state(false);
  /// What casting the open file would mean, computed once when the picker opens, so no row runs a
  /// probe of its own.
  plan = $state<{
    /// **The resolved source, not `player.filePath`**: for a completed torrent the file on disk,
    /// where the player holds a loopback URL.
    src: string;
    container: string;
    verdict: CastVerdict;
    /// The same asked of AirPlay's decoder set; null off macOS.
    airplayVerdict: CastVerdict | null;
    streaming: boolean;
  } | null>(null);
  /// The live session's transport: the controls, the poll and the disconnect route on it.
  transport = $state<Transport>('cast');
  /// Bumped when a device profile changes, so rows recompute their line.
  profileRevision = $state(0);
  /// How many times this search rebuilt discovery: after one or two the picker says "still
  /// looking", not "not found".
  rebuilds = $state(0);
  /// The second discovery has not finished its first sweep, so a row that shows only Cast may still
  /// gain DLNA: SSDP is answered at leisure, mDNS at once.
  dlnaSweeping = $state(false);
  /// The system sees at least one AirPlay receiver; macOS does not say which.
  airplayRoutes = $state(false);
  /// The AirPlay session plays an HLS rendition with every track, so the track menus switch the
  /// receiver itself.
  airplayTracks = $state(false);
  /// Bumped when the AirPlay settings or the receivers' memory change.
  airplayRevision = $state(0);
  /// A standing line on the casting screen for what the session gave up.
  notice = $state<string | null>(null);
  /// "Convert for the TV?", asked and not yet answered (`CastConvertDialog`). Raw:
  /// `acceptConversion` compares `device` by identity to reuse the live connection.
  offer = $state.raw<ConvertOffer | null>(null);
  /// The session plays a conversion made on this machine while it plays.
  converting = $state(false);

  /// One row per television: the two discoveries merged by address.
  get tvs(): TvDevice[] {
    const byIp = new Map<string, TvDevice>();
    for (const c of this.devices) {
      byIp.set(c.ip, {
        key: deviceKey(c.id, c.name, c.model),
        name: c.name,
        model: c.model,
        ip: c.ip,
        cast: c,
      });
    }
    for (const d of this.dlnaDevices) {
      const existing = byIp.get(d.ip);
      if (existing) {
        existing.dlna = d;
        continue;
      }
      byIp.set(d.ip, {
        key: deviceKey(d.id, d.name, d.model),
        name: d.name,
        model: d.model,
        ip: d.ip,
        dlna: d,
      });
    }
    return [...byIp.values()];
  }

  /// A session exists, from connect until disconnect — the window is a remote.
  active = $state(false);
  /// Ends whose connection is still being let go (`endCast`): `active` is already false, but the
  /// television may still be attached. Read by what must stay hidden from it (the Now Playing
  /// veil). A count, since two ends can overlap.
  closing = $state(0);
  /// Queue moves under way (`castFollow`): mpv already names the next file while the session's
  /// paths describe the previous one, so Now Playing names nothing. Not `session.advancing`, which
  /// a DLNA subtitle reload holds as well.
  following = $state(0);
  deviceName = $state<string | null>(null);
  /// The session's device as its row drew it, for the icon over the disconnect button. AirPlay's
  /// mark until the chosen set is known.
  kind = $state<DeviceKind | 'airplay' | null>(null);
  /// cast/castv2.rs's state string: connecting | connected | loading | buffering | playing | paused
  /// | ended | stopped | error.
  state = $state('idle');
  time = $state(0);
  duration = $state(0);
  volume = $state(1);
  muted = $state(false);
  /// Whether the receiver has reported a volume at all, and whether it declared it fixed
  /// (`controlType: "fixed"`). Either way the slider is disabled.
  volumeKnown = $state(false);
  volumeFixed = $state(false);

  get volumeAdjustable(): boolean {
    return this.volumeKnown && !this.volumeFixed;
  }

  get paused(): boolean {
    return this.state === 'paused';
  }
  get busy(): boolean {
    return (
      this.state === 'connecting' ||
      this.state === 'preparing' ||
      this.state === 'loading' ||
      this.state === 'buffering'
    );
  }
  /// The television owns playback and this window is a remote. False while connecting or preparing,
  /// when local playback goes on and the controls stay local.
  get remote(): boolean {
    return this.active && this.state !== 'connecting' && this.state !== 'preparing';
  }
  /// The cast button's lit state: not while an AirPlay viewer is still choosing in the system's
  /// list.
  get engaged(): boolean {
    return this.active && !(this.transport === 'airplay' && this.state === 'connecting');
  }
}

export const cast = new Cast();

function deviceKey(id: string, name: string, model: string): string {
  return id || `${name}|${model}`;
}

/** What a session holds beside the reactive mirror. Plain, not `$state`: nothing draws it. */
class Session {
  pollTimer: ReturnType<typeof setInterval> | null = null;
  /// The number of the start in charge. Every start takes a new one (`beginAttempt`) and the end of
  /// a session bumps it; code that awaited anything compares it before acting.
  attempt = 0;
  /// The last audio switch inside a session, and the last one whose load the receiver took. A
  /// switch overtaken before its load does not load; one whose load returns after a newer switch's
  /// (`switchLoaded` past it) lets its copy go.
  switchSeq = 0;
  switchLoaded = 0;
  /// The attempt that last started a conversion: a superseded one stops its encoder only when
  /// nobody newer took the conversion over.
  convertAttempt = 0;
  /// A poll is running: the next tick waits for it rather than acting on the same status twice.
  polling = false;
  loadStartedAt = 0;
  /// An AirPlay session became an external route. Until then the viewer is still choosing, the
  /// local player plays, and the fetch timeouts have not started.
  airplayLive = false;
  /// The HLS rendition's tracks by mpv id, in its master's order; null on the MP4 copy or the
  /// original file.
  airplayHls: { audioIds: number[]; subIds: number[] } | null = null;
  /// The receiver chosen, by the name it announces: refusals are filed under it.
  airplayReceiver: string | null = null;
  /// The kind of picture this session sends, for the refusal memory.
  airplayKind: PictureKind = 'sd';
  /// One fallback per file: a copy that is refused too is the session's end.
  airplayFellBack = false;
  /// Whether local playback was running when the cast started: what the handback resumes to.
  resumeUnpaused = false;
  /// What an end hands back before the television has its file. `local`: a fresh start prepares and
  /// mpv plays on, nothing to hand back. `queued`: mpv is paused for a file the television does not
  /// have yet, which resumes at its own place, never at the position reported for the file before.
  /// null once the television has it.
  handover: 'local' | 'queued' | null = null;
  /// The load `handover` is about: an end resumes a `queued` file only while mpv is still on it.
  handoverOf: Admitted | null = null;
  /// The device this session belongs to. **The session is to the device, not to one file**:
  /// advancing an episode is a re-LOAD, not a disconnect.
  currentDevice: TvDevice | null = null;
  /// The original source the running cast was started from (a torrent's file on disk), which an
  /// audio switch re-prepares; the served path may be a copy.
  castSrcPath: string | null = null;
  /// A torrent still downloading: its file on disk, or its folder before the file exists. Never
  /// read or served (a hole reads as zeros), only for the privacy checks. Null for every other
  /// source, and when the folder could not be learned.
  castDiskPath: string | null = null;
  /// That folder could not be learned at all, so the torrent is treated as private: no title to the
  /// receiver, nothing named in Now Playing. Reset with `castDiskPath`.
  castFolderUnknown = false;
  /// What the receiver was told the film is called (`receiverTitle`), read when the start admitted
  /// the path: a reload inside the session says the same. Null for a private source.
  castTitle: string | null = null;
  /// null = progressive MP4, else the HLS segment format. Fixed at cast start; the audio switch
  /// follows it.
  sessionHls: 'ts' | 'fmp4' | null = null;
  /// The prepared copy served instead of the original, and whether its source is private: such a
  /// copy must not outlive the session (casting.md, privacy).
  preparedPath: string | null = null;
  preparedHidden = false;
  /// The external subtitle a DLNA renderer was handed with the file.
  dlnaSubPath: string | null = null;
  /// What a DLNA renderer was handed for the film, the original or its copy with the sound
  /// re-encoded: a reload inside the session sends it again.
  dlnaPath: string | null = null;
  /// The conversion this session plays (`castConverted`), or null for a file as it is or prepared.
  conversion: ConvertInfo | null = null;
  /// That conversion began from a remembered "don't ask again" rather than a yes in the dialog: the
  /// queue carries it on only within what was remembered (`withinRemembered` in `session.ts`).
  convertRemembered = false;
  /// The sound track that conversion carries, by its place among the film's own tracks: a restart
  /// keeps it, not the local pick.
  convertAudio = 0;
  /// The sound track of the conversion last begun, before the encoder has answered: a seek begins
  /// the stream again with it. `convertAudio` stays the track the television has.
  convertAudioAsked = 0;
  /// Seconds the transport's clock is behind the film's: where a DLNA conversion's stream begins. 0
  /// for everything else.
  convertOffset = 0;
  /// A seek on a transport that cannot seek a conversion (DLNA): the stream is begun again there.
  /// null when the transport seeks itself.
  convertSeek: ((time: number) => void) | null = null;
  /// The file mpv had open when that conversion began (the local path): a seek or a sound-track
  /// restart is of that file only.
  convertOf: string | null = null;
  /// The conversion being loaded is to stand paused once the television takes it: the reload plays
  /// it, which the viewer did not ask for.
  pauseAfterLoad = false;
  /// Keeps the poll from acting while a queue move or a DLNA subtitle reload is in flight: the
  /// television reports the old file as ended for a second or two. A count, so one ending does not
  /// lift the guard from under another.
  advancing = 0;
}

export const session = new Session();

/**
 * What Now Playing's veil needs to know of the session (`now-playing-veil.ts`): whether a
 * television may still see what it says, the file's paths on disk, and whether that cannot be told
 * yet, which counts as private.
 */
export function castPrivacy(): { casting: boolean; paths: (string | null)[]; unknown: boolean } {
  return {
    casting: cast.active || cast.closing > 0,
    paths: [session.castSrcPath, session.castDiskPath],
    unknown: cast.following > 0 || session.castFolderUnknown,
  };
}
