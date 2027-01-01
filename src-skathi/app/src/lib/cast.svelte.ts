/**
 * Casting to TV: the page's half of the host's `cast/`, `dlna/` and `airplay/`.
 *
 * While a session is active the player window is a remote control: mpv sits paused on the file, the
 * position flows *back* from the TV (polled at 2 Hz; the host extrapolates between the receiver's 1
 * Hz reports), and disconnecting hands playback to mpv at the TV's position. Reads `player`'s
 * mirrors, never the other way round.
 *
 * This file is the public face; the code is in `cast/`, one module per seam, each importing only
 * the ones before it in this order: state, prefs, conversion, record, link, devices, diagnosis, ladder,
 * discovery, prepare, controls, handback, airplay, session, tracks.
 */

export {
  AIRPLAY_DEVICE,
  cast,
  castPrivacy,
  type Anchor,
  type CastDevice,
  type CastVerdict,
  type DeviceKind,
  type DlnaDevice,
  type Transport,
  type TvDevice,
} from './cast/state.svelte';
export { castCacheCapGb, castMode, setCastCacheCapGb, setCastMode, type CastMode } from './cast/prefs';
export { codecName, convertKind } from './cast/conversion';
export { forgetConversions, loadAllowances, sizeLabel, type ConvertAllowance, type ConvertScope } from './cast/convert-memory';
export { castLink, castLinkLine } from './cast/link.svelte';
export { nearLevel, swarmLevel, tvLevel, type LinkCause, type LinkLevel } from './cast/link';
export { lastCastSession, type CastRecord } from './cast/record';
export {
  castStateLabel,
  deviceIsVideoCapable,
  deviceKind,
  deviceProfile,
  deviceSummary,
  dlnaTakesFile,
  pinnedUnavailable,
  plannedTransport,
  setDeviceTransport,
  transportFor,
} from './cast/devices';
export { checkLabel, checkNote, diagnoseDevice, diagnosisText, type CheckLine } from './cast/diagnosis';
export { airplaySummary, airplayVerdict, castVerdict, refreshCastPlan } from './cast/ladder';
export { startCastDiscovery, stopCastDiscovery } from './cast/discovery';
export {
  castNudgeVolume,
  castSeek,
  castSeekBy,
  castSetVolume,
  castToggleMute,
  castTogglePause,
  castUnmute,
} from './cast/controls';
export { disconnectCast, endCast } from './cast/handback';
export { airplayAudioSource } from './cast/airplay';
export {
  acceptConversion,
  castAdvance,
  castCurrentFile,
  castFollow,
  castFollowing,
  castOverAirPlay,
  declineConversion,
} from './cast/session';
export { castRefusesAudio, castSwitchAudio, castSwitchSub } from './cast/tracks';
