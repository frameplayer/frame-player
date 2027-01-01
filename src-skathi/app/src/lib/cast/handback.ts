/** The end of a session: the poll stops, the television lets go and mpv takes over at its position. */

import { castConvertStop, castForgetPrepared, castPrepareCancel, transportDisconnect } from '$host/cast';
import { command, setProperty } from '$host/mpv';

import { frameStepBeforeSeek, frameStepLoadToken } from '../frame-step.svelte';
import { showOsd } from '../osd.svelte';
import { player } from '../player.svelte';
import { suspendThumbs } from '../thumbs.svelte';
import { t } from '../i18n.svelte';
import { resetLink } from './link.svelte';
import { castCacheCapGb } from './prefs';
import { castRecord, noteSession } from './record';
import { cast, session, type Admitted } from './state.svelte';

/// Whether mpv is still on the load a start admitted.
export function stillOn(admitted: Admitted): boolean {
  return player.filePath === admitted.path && frameStepLoadToken() === admitted.load && player.fileLoads === admitted.loads;
}

export function stopPoll() {
  if (session.pollTimer !== null) {
    clearInterval(session.pollTimer);
    session.pollTimer = null;
  }
}

/// The end of a session still under way. A start waits for it (`endSettled`), or that end would
/// disconnect the new session's connection (one per transport on the host) and clear what it had
/// just set.
let ending: Promise<void> = Promise.resolve();

/// Resolves once no end of a session is under way.
export function endSettled(): Promise<void> {
  return ending;
}

/**
 * End the session and hand playback back to mpv. Every path raises a popup, which replaces the
 * sticky "connecting" one.
 */
export async function endCast(opts: {
  osd: string;
  resumeLocal: boolean;
  resumePaused?: boolean;
}): Promise<void> {
  // Whatever was in flight for this session is no longer in charge.
  session.attempt++;
  // The load the session handed back belongs to: another one opened while this end waits is neither
  // sought nor unpaused.
  const file = player.filePath;
  // …nor the same path opened again: the path alone cannot tell that apart.
  const loaded = frameStepLoadToken();
  stopPoll();
  suspendThumbs(false);
  // A session that failed before its first poll still gets a record.
  if (!castRecord || castRecord.endedAt !== null) noteSession({ state: cast.state, error: null, fetches: 0 });
  noteSession(null, opts.osd);
  let ended!: () => void;
  const previous = ending;
  // Chained: two ends under way at once are both waited for.
  ending = new Promise<void>((resolve) => (ended = resolve)).then(() => previous);
  const wasActive = cast.active;
  const handover = session.handover;
  const handoverOf = session.handoverOf;
  session.handover = null;
  session.handoverOf = null;
  // What this session hid from the television stays hidden until the transport is let go.
  cast.closing++;
  cast.active = false;
  cast.state = 'idle';
  cast.deviceName = null;
  cast.kind = null;
  // A prepare and a conversion die with the session. Awaited: a stop that reached the host after
  // the next start would end that one instead.
  let reported = 0;
  try {
    await castPrepareCancel().catch(() => {});
    await castConvertStop().catch(() => {});
    reported = await transportDisconnect(cast.transport).catch(() => 0);
  } finally {
    cast.closing--;
  }
  // A converted DLNA stream's clock begins at zero where the conversion began.
  const lastTime = reported > 0 ? reported + session.convertOffset : 0;
  session.conversion = null;
  session.convertRemembered = false;
  session.convertOffset = 0;
  session.convertSeek = null;
  session.convertOf = null;
  cast.converting = false;
  session.airplayLive = false;
  // A private file's copy must not outlive its session, nor anyone's with the cache set to "keep
  // nothing". The host cleans HLS sessions itself.
  if (session.preparedPath && (session.preparedHidden || castCacheCapGb() === 0)) {
    void castForgetPrepared({ path: session.preparedPath }).catch(() => {});
  }
  session.preparedPath = null;
  session.preparedHidden = false;
  session.dlnaPath = null;
  // Now Playing's veil reads these while a transport is being let go: another end still under way
  // clears them.
  if (cast.closing === 0) {
    session.castSrcPath = null;
    session.castDiskPath = null;
    session.castFolderUnknown = false;
  }
  session.castTitle = null;
  session.sessionHls = null;
  session.dlnaSubPath = null;
  session.airplayHls = null;
  cast.airplayTracks = false;
  cast.notice = null;
  resetLink();
  session.airplayReceiver = null;
  session.currentDevice = null;
  cast.transport = 'cast';
  showOsd(opts.osd);
  try {
    const same = () => player.hasFile && player.filePath === file && frameStepLoadToken() === loaded;
    if (!wasActive || handover === 'local' || !opts.resumeLocal || !same()) return;
    // A file paused for a television that never had it is resumed only while mpv is still on that
    // load.
    if (handover === 'queued' && handoverOf && !stillOn(handoverOf)) return;
    // What the television reports is the file before's: this one stays at its own place.
    const target = handover === 'queued' ? 0 : lastTime > 0 ? lastTime : cast.time;
    // The frame stepper may have left mpv decoding backward; if it refuses to turn, neither the
    // seek nor the resume is sent.
    const forward = await (frameStepBeforeSeek() ?? Promise.resolve()).then(
      () => true,
      () => false,
    );
    // Checked again after that wait, which a turn forward makes real.
    if (forward && same() && target > 0 && Number.isFinite(target)) {
      await command('seek', [target, 'absolute']).catch(() => {});
    }
    const unpause = forward && session.resumeUnpaused && !opts.resumePaused && same();
    if (unpause) {
      await setProperty('pause', false).catch(() => {});
    }
  } finally {
    // Only now may a waiting start begin: the seek and the unpause above would otherwise land on
    // its session.
    ended();
  }
}

/** The user's own "continue here" action. */
export async function disconnectCast(): Promise<void> {
  await endCast({ osd: t('cast.stopped'), resumeLocal: true });
}
