/** The remote control: the live transport's verbs, answered optimistically. */

import { transportControl } from '$host/cast';

import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { showVolumeOsd } from '../volume-osd';
import { linkSought } from './link.svelte';
import { cast, session } from './state.svelte';

// ---- Remote controls --------------------------------------------------------

/// The host is told which transport carries the session; all three answer the same actions.

/// A refused command is said: a renderer answers refusals in earnest (UPnP 606 "not authorized",
/// 701 "transition not available").
function reportControlFailure(e: unknown) {
  console.warn('cast control failed:', e);
  showOsd(t('cast.command_failed'));
}

export function castTogglePause() {
  // A conversion being loaded has no poll and nothing to pause yet: the choice is kept for the end
  // of the load.
  if (cast.converting && cast.state === 'loading' && session.pollTimer === null) {
    session.pauseAfterLoad = !session.pauseAfterLoad;
    return;
  }
  void transportControl(cast.transport, { action: cast.paused ? 'play' : 'pause', value: null }).catch(
    reportControlFailure,
  );
  // Ahead of the next status report, half a second away.
  cast.state = cast.paused ? 'playing' : 'paused';
}

export function castSeek(time: number) {
  const clamped = Math.max(0, Math.min(cast.duration || time, time));
  // A DLNA conversion cannot be seeked: it is begun again at the target, which moves the playhead.
  if (session.convertSeek) {
    session.convertSeek(clamped);
    return;
  }
  cast.time = clamped;
  linkSought();
  void transportControl(cast.transport, { action: 'seek', value: clamped }).catch(reportControlFailure);
}

export function castSeekBy(delta: number) {
  castSeek(cast.time + delta);
}

/// TV volume is the receiver's own 0..1. Silent — the volume bar shows itself.
export function castSetVolume(frac: number) {
  if (!cast.volumeAdjustable) return;
  const next = Math.max(0, Math.min(1, frac));
  cast.volume = next;
  void transportControl(cast.transport, { action: 'volume', value: next }).catch(() => {});
}

/// The wheel/keys path, with the OSD. A device whose volume is fixed or never reported gets the
/// explanation.
export function castNudgeVolume(delta: number) {
  if (!cast.volumeAdjustable) {
    showOsd(t('cast.volume_fixed'));
    return;
  }
  castSetVolume(cast.volume + delta);
  showVolumeOsd(cast.volume * 100, cast.volume);
}

/// The receiver's sound back on as its volume is raised, as `unmute` in player.svelte.ts.
export function castUnmute() {
  if (!cast.muted || !cast.volumeAdjustable) return;
  cast.muted = false;
  void transportControl(cast.transport, { action: 'mute', value: 0 }).catch(() => {});
}

export function castToggleMute() {
  // A receiver that declares its volume fixed ignores mute too.
  if (!cast.volumeAdjustable) {
    showOsd(t('cast.volume_fixed'));
    return;
  }
  const next = !cast.muted;
  cast.muted = next;
  void transportControl(cast.transport, { action: 'mute', value: next ? 1 : 0 }).catch(() => {});
  showOsd(t(next ? 'osd.sound_off' : 'osd.sound_on'));
}
