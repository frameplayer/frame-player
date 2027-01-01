/**
 * Starting a session on each transport, the status poll that runs it, and the queue it follows. One
 * module because these call one another in a circle.
 */

import {
  airplayOpen,
  airplayReplace,
  airplaySelect,
  castConnect,
  castConvertEncoder,
  castConvertStart,
  castConvertStatus,
  castConvertStop,
  castLoad,
  castLoadConverted,
  castLoadUrl,
  castServeTorrent,
  dlnaConnect,
  dlnaDisconnect,
  dlnaLoad,
  dlnaLoadConverted,
  dlnaLoadUrl,
  transportControl,
  transportDisconnect,
  transportStatus,
} from '$host/cast';
import { torrentStatus } from '$host/torrents';
import { getProperty, setProperty } from '$host/mpv';

import {
  airplayMode,
  airplayRefusals,
  hlsRefused,
  hlsWorthIt,
  pictureKind,
  tracksPlan,
  wantsHls,
} from '../airplay-choice';
import { isPrivatePath } from '../history.svelte';
import { isPluginRef } from '../plugins/sources';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { displayName } from '../format';
import { isNetworkSource, player, soundOnly } from '../player.svelte';
import { suspendThumbs } from '../thumbs.svelte';
import { frameStepLoadToken } from '../frame-step.svelte';
import { IS_MAC } from '../platform';
import { neighbor, opensApart, playEntry, playlist, type PlaylistEntry } from '../playlist.svelte';
import { adoptAirPlayHls, airplayFallback, dropRendition, airplayNeedsCopy, airplaySelection, prepareAirPlayCopy, prepareAirPlayHls } from './airplay';
import { deviceKind, dlnaDeliveryExt, dlnaRefusal, dlnaRefused, dlnaSoundFor, loadSuperseded, extensionOf, mimeAdvertised, refusedKey, asIsKey, servedAsIs, transportFor } from './devices';
import { endCast, endSettled, stillOn, stopPoll } from './handback';
import { cannotOpenText, convertAudioIndex, convertFailureText, convertTarget } from './conversion';
import { feedLink, nextLink } from './link.svelte';
import { allowConversion, conversionAllowed, convertSignature, type ConvertScope, type ConvertSignature } from './convert-memory';
import { airplayVerdict, castVerdict, conversionLimit, resolveCastSource } from './ladder';
import { castMode } from './prefs';
import {
  copyIsPrivate,
  dlnaSubtitle,
  dropPrepared,
  hlsVariant,
  prepareDlnaSound,
  prepareForCast,
  prepareHls,
  prepareSound,
  recordPrepared,
  selectedAudioParams,
} from './prepare';
import { noteConversion, noteMime, noteNextItem, noteRefusal, noteSession } from './record';
import { AIRPLAY_DEVICE, cast, session, type Admitted, type Anchor, type CastStatusMsg, type TvDevice, type Transport } from './state.svelte';

/// The television never fetched a byte this long after the LOAD was accepted: a firewall, or a
/// router that isolates clients.
const FETCH_TIMEOUT_MS = 8000;

const POLL_MS = 500;

let sawPlayback = false;

/// What an end hands back while this start's file is not on the television yet, and for which load.
function handOver(kind: 'local' | 'queued', admitted: Admitted) {
  session.handover = kind;
  session.handoverOf = admitted;
}

function beginAttempt(): number {
  // A new start is in charge from here; whatever an earlier one left local belongs to it.
  session.handover = null;
  session.handoverOf = null;
  return ++session.attempt;
}

/// Still the start in charge: nothing replaced or ended this session while it waited.
function live(attempt: number): boolean {
  return session.attempt === attempt;
}

/// The queue reached a file that goes over the device's other transport (`to`). The old connection
/// is let go first, so the television stops the previous file; the poll stops with it and the start
/// restarts it. A connect that fails after this ends the session through `endCast`, which then
/// disconnects the new transport.
async function leaveTransport(to: Transport): Promise<void> {
  stopPoll();
  const from = cast.transport;
  cast.transport = to;
  cast.time = player.timePos;
  await transportDisconnect(from).catch(() => 0);
}

/**
 * Connect to a device and hand it the current file. The sticky "connecting" popup goes up first,
 * and every exit path replaces it.
 */
export async function castCurrentFile(
  device: TvDevice,
  opts: { keepSession?: boolean; forceTransport?: Transport } = {},
): Promise<boolean> {
  const keep = opts.keepSession === true;
  // A re-load inside a session may not fall back again, or a transport that keeps refusing would
  // ping-pong.
  if (!keep && !opts.forceTransport) fellBack = false;
  if (device.airplay) return castOverAirPlay(null, keep);
  const mine = beginAttempt();
  // The file this start is for: a verdict read later plans this one, not one opened meanwhile.
  const opened = player.filePath;
  // And the load of it, which tells the same path opened again apart.
  const admitted: Admitted = { path: opened, load: frameStepLoadToken(), loads: player.fileLoads };
  // An end still under way would let go of this start's connection.
  await endSettled();
  if (!live(mine)) return false;
  // A conversion offered for another device or file is not the question any more.
  if (!keep) cast.offer = null;
  session.currentDevice = device;
  cast.kind = deviceKind(device);
  const path = player.filePath;
  if (!path) return false;
  // Read with the path, before the first wait: see `receiverTitle`.
  const title = receiverTitle(path);
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if ('refuse' in resolved) return cannotStart(keep, resolved.refuse);
  // Nothing can be prepared from bytes that have not arrived: the stream goes as it is, or is
  // refused.
  if ('stream' in resolved) {
    // The encoder of a converted session ends before the torrent's stream takes the renderer.
    await clearConversion();
    if (!live(mine)) return false;
    return castTorrentStream(device, resolved.stream, keep, path, title, mine);
  }
  const src = resolved.src;
  const transport = opts.forceTransport ?? transportFor(device, src);
  if (transport === 'dlna') {
    // A container this renderer already failed to open is converted again without a second failure.
    if (keep && session.conversion?.target === 'ts' && dlnaRefused.has(refusedKey(device, dlnaDeliveryExt(device, src)))) {
      const within = await withinRemembered(device, ['refused'], dlnaDeliveryExt(device, src));
      if (!live(mine)) return false;
      if (within) return castConverted(device, 'ts', true);
      // Beyond what was remembered: asked, with the session ended first, as on Cast below.
      const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
      if (!live(mine)) return false;
      const reason = cannotOpenText(video, dlnaDeliveryExt(device, src));
      if (!(await endKept(reason))) return false;
      return offerConversion(device, reason, false, path, { why: ['refused'], container: dlnaDeliveryExt(device, src) });
    }
    // Refused before in this run, and a conversion the viewer allowed: no second failure first.
    if (dlnaRefused.has(refusedKey(device, dlnaDeliveryExt(device, src)))) {
      const sig = (await conversionLimit()) === null ? await signatureOf(device, 'refused', dlnaDeliveryExt(device, src)) : null;
      if (!live(mine)) return false;
      if (sig && conversionAllowed(device, sig)) {
        const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
        if (!live(mine)) return false;
        return offerConversion(device, cannotOpenText(video, dlnaDeliveryExt(device, src)), false, path, { why: ['refused'], container: dlnaDeliveryExt(device, src) });
      }
    }
    await clearConversion();
    if (!live(mine)) return false;
    return castOverDlna(device, src, keep, mine, title, admitted);
  }

  const verdict = await castVerdict(src, opened);
  // Another file opened while the verdict waited: it could be of that file's codecs.
  if (!live(mine) || player.filePath !== opened) return false;
  if (verdict.kind === 'refuse') {
    if (verdict.convert) {
      // Inside a conversion the viewer accepted the next episode is converted too, within what was
      // remembered if that is what began it.
      const target = keep ? session.conversion?.target : undefined;
      if (target) {
        const within = await withinRemembered(device, castWhys(device, src), dlnaDeliveryExt(device, src));
        if (!live(mine)) return false;
        if (within) return castConverted(device, target, true);
      }
      // The session ends before the question, so the television is not left on the previous file,
      // and the file open here is not sought to where that one was.
      if (keep && cast.active && !(await endKept(verdict.reason))) return false;
      return offerConversion(device, verdict.reason, !keep, path, { why: castWhys(device, src), container: dlnaDeliveryExt(device, src) });
    }
    return cannotStart(keep, verdict.reason);
  }
  await clearConversion();
  if (!live(mine)) return false;

  // Also when the queue leaves a DLNA session for Cast: the old connection is let go first.
  if (!keep || cast.transport !== 'cast') {
    if (keep) {
      await leaveTransport('cast');
      if (!live(mine)) return false;
    }
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      await castConnect({ device: device.cast });
    } catch (e) {
      console.warn('cast_connect failed:', e);
      if (!live(mine)) return false;
      lastFailure = t('cast.err_unreachable');
      if (keep) await endCast({ osd: lastFailure, resumeLocal: true });
      else showOsd(lastFailure);
      return false;
    }
    if (!live(mine)) return false;
    // Only on a fresh session: following the queue or a fallback from DLNA finds mpv paused by the
    // session, and what it resumes to was read when it began.
    if (!keep && !opts.forceTransport) session.resumeUnpaused = !player.paused;
  }
  cast.transport = 'cast';

  cast.active = true;
  cast.deviceName = device.name;
  cast.state = keep ? 'loading' : 'connecting';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;

  // Local playback goes on through the prepare, so the casting screen stays down.
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  const hidden = isPrivatePath(src);
  session.castTitle = hidden ? null : title;
  const mode = castMode();
  // In HLS mode everything goes through the segmenter, direct-play files included.
  session.sessionHls = mode === 'hls' ? await hlsVariant() : null;
  if (!live(mine)) return false;
  let castPath = src;
  // Read again: the viewer may have picked another track while the connection was made.
  const plan = soundOnly(player) ? await castVerdict(src, opened) : verdict;
  if (!live(mine)) return false;
  const sound = plan.kind === 'prepare' ? plan.sound : undefined;
  // The copy's mode is fixed here: a newer load may install another while it is made.
  const progressive = !session.sessionHls;
  // The copy the queue's previous file played: let go once the television has the new one, or once
  // the session ends without it.
  let replaced: { path: string; hidden: boolean } | null = null;
  if (session.sessionHls || plan.kind === 'prepare') {
    cast.state = 'preparing';
    // An end meanwhile leaves mpv playing where it is.
    if (!keep && !opts.forceTransport) handOver('local', admitted);
    else if (keep) handOver('queued', admitted);
    // A session that replaces this one while it prepares may stream HLS.
    const hls = session.sessionHls;
    const alive = () => live(mine);
    try {
      // A sound copy is of the track its plan was made for, with nothing awaited in between.
      if (sound && !hls) castPath = await prepareSound(src, sound, plan.kind === 'prepare' ? (plan.track ?? null) : null, alive);
      else {
        const { audioIndex, channels } = await selectedAudioParams();
        if (!live(mine)) return false;
        // The prepare opens the film alone: a dub from a separate file cannot go, and is not
        // swapped for another track behind the viewer's back.
        if (audioIndex === null) {
          await startFailed(keep, t('cast.external_audio'));
          return false;
        }
        castPath = hls
          ? await prepareHls(src, verdict.transcodeAudio, audioIndex, channels, hls === 'fmp4', alive)
          : await prepareForCast(src, verdict.transcodeAudio, audioIndex, channels, undefined, alive);
      }
    } catch (e) {
      console.warn('cast prepare failed:', e);
      // Canceled by an endCast from elsewhere, which already spoke.
      if (live(mine)) await startFailed(keep, t('cast.prepare_failed'));
      return false;
    }
    if (!live(mine)) {
      // Nothing else will forget a private copy.
      if (progressive && castPath !== src) dropPrepared(castPath, hidden);
      return false;
    }
    if (progressive) replaced = recordPrepared(castPath, hidden, true);
  }

  // On every way out the previous copy is let go: the record has moved on, and nothing else names
  // it.
  try {
    // mpv stands down but keeps the file: tracks, chapters and the storyboard keep feeding the
    // interface, and the handback is a seek.
    await setProperty('pause', true).catch(() => {});
    if (session.handover === 'local') handOver('queued', admitted);
    if (!live(mine)) return false;
    cast.state = 'loading';
    cast.time = player.timePos;
    session.loadStartedAt = Date.now();

    try {
      await castLoad({
        path: castPath,
        position: player.timePos,
        title: hidden ? null : title,
        hidden: copyIsPrivate(castPath, hidden),
        hls: session.sessionHls,
      });
    } catch (e) {
      console.warn('cast_load failed:', e);
      if (!live(mine)) return false;
      // A track picked meanwhile took the receiver over (`castSwitchAudio`): the session goes on
      // with that load.
      if (loadSuperseded(String(e))) {
        startPoll();
        return true;
      }
      await endCast({ osd: t('cast.err_load'), resumeLocal: true });
      return false;
    }
    if (!live(mine)) return false;
    // The receiver's clock is now the one an end hands back.
    session.handover = null;

    startPoll();
    return true;
  } finally {
    if (replaced) dropPrepared(replaced.path, replaced.hidden);
  }
}

/// Bytes of lead the television gets before it is told to start. A receiver has its own HTTP
/// timeouts, and a read that blocks on a dry swarm may end the session; the lead also covers a
/// renderer's opening probes (the header, an MKV's cues at the end).
const STREAM_LEAD_BYTES = 24 * 1024 * 1024;
/// Give up leading and hand it over anyway: a slow swarm is the viewer's to judge.
const STREAM_LEAD_TIMEOUT_MS = 45_000;

/**
 * Cast a torrent that is still downloading, from librqbit's blocking stream: the television's Range
 * requests become piece priority. Through the cast server's one source behind a token, never the
 * loopback torrent server, which would publish every torrent on the LAN. Never from the sparse
 * file: a hole reads back as zeros.
 */
async function castTorrentStream(
  device: TvDevice,
  stream: { infoHash: string; index: number; name: string; ext: string; diskPath: string | null },
  keep: boolean,
  path: string,
  title: string | null,
  mine: number,
): Promise<boolean> {
  // A renderer that lists the container takes the release untouched. A Chromecast takes it only if
  // it needs no repacking: half a film remuxed is half a film.
  const renderer = device.dlna;
  const rendererMime = renderer ? mimeAdvertised(renderer.mimes, stream.ext) : null;
  const dlnaTakes = rendererMime !== null;
  const castTakes =
    !dlnaTakes && !!device.cast && (await castVerdict(stream.name)).kind === 'direct';
  if (!live(mine)) return false;
  if (!dlnaTakes && !castTakes) {
    showOsd(renderer ? t('cast.stream_format', { what: stream.ext || '?' }) : t('cast.stream_needs_dlna'));
    return false;
  }
  const deviceIp = dlnaTakes ? renderer!.ip : device.cast!.ip;

  // A sticky popup, replaced on every exit path.
  showOsd(t('cast.stream_buffering', { percent: 0 }), { sticky: true });
  const until = Date.now() + STREAM_LEAD_TIMEOUT_MS;
  let fileSize = 0;
  for (;;) {
    const status = await torrentStatus<{ file_done: number; file_size: number }>({
      infoHash: stream.infoHash,
      index: stream.index,
    }).catch(() => null);
    // A start overtaken here would disconnect the transport a newer one is using.
    if (!live(mine)) return false;
    const done = status?.file_done ?? 0;
    if (status?.file_size) fileSize = status.file_size;
    const target = Math.min(STREAM_LEAD_BYTES, status?.file_size ?? STREAM_LEAD_BYTES);
    if (done >= target || Date.now() > until) break;
    showOsd(t('cast.stream_buffering', { percent: Math.round((done / target) * 100) }), {
      sticky: true,
    });
    await new Promise((r) => setTimeout(r, 500));
    // Ended or replaced during the lead: nothing of this start reaches a television.
    if (!live(mine)) return false;
  }

  // A live session over the other transport is let go first.
  const transport: Transport = dlnaTakes ? 'dlna' : 'cast';
  if (!keep || cast.transport !== transport) {
    if (keep) {
      await leaveTransport(transport);
      if (!live(mine)) return false;
    }
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      if (dlnaTakes) {
        await dlnaConnect({ device: renderer });
      } else {
        await castConnect({ device: device.cast });
      }
    } catch (e) {
      console.warn('stream connect failed:', e);
      if (!live(mine)) return false;
      if (keep) await endCast({ osd: t('cast.err_unreachable'), resumeLocal: true });
      else showOsd(t('cast.err_unreachable'));
      return false;
    }
    if (!live(mine)) return false;
    // A queue advance finds mpv paused by the session.
    if (!keep) session.resumeUnpaused = !player.paused;
  }
  // The file this start admitted, and the folder its download lies in. A folder that could not be
  // learned is private: a missing title is the smaller harm (casting.md, privacy).
  const folderUnknown = stream.diskPath === null;
  const hidden = isPrivatePath(path) || folderUnknown || isPrivatePath(stream.diskPath!);
  let url: string;
  try {
    url = await castServeTorrent<string>({
      infoHash: stream.infoHash,
      index: stream.index,
      name: stream.name,
      deviceIp,
      hidden,
    });
  } catch (e) {
    console.warn('cast_serve_torrent failed:', e);
    // Replaced by a newer load, whose start owns the session.
    if (live(mine) && !loadSuperseded(String(e))) showOsd(t('cast.err_load'));
    return false;
  }
  if (!live(mine)) return false;

  cast.transport = transport;
  suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.state = 'loading';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = null;
  session.castDiskPath = stream.diskPath;
  session.castFolderUnknown = folderUnknown;
  session.castTitle = hidden ? null : title;
  session.sessionHls = null;

  await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  session.loadStartedAt = Date.now();
  session.dlnaSubPath = dlnaTakes ? dlnaSubtitle() : null;
  try {
    if (dlnaTakes) {
      await dlnaLoadUrl({
        subtitle: session.dlnaSubPath,
        url,
        position: player.timePos,
        title: hidden ? null : title,
        duration: player.duration,
        // The renderer's own spelling, from the Sink list the host negotiates against again.
        mime: rendererMime ?? 'video/mp4',
        // The renderer decides seekability from the metadata, size included.
        size: fileSize,
      });
      // The load answers nothing: this is what it offered.
      if (live(mine)) noteMime(rendererMime);
    } else {
      await castLoadUrl({
        url,
        name: stream.name,
        position: player.timePos,
        title: hidden ? null : title,
      });
    }
  } catch (e) {
    console.warn('stream load failed:', e);
    // Replaced by a newer load, whose start owns the session.
    if (!live(mine) || loadSuperseded(String(e))) return false;
    await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;
  startPoll();
  return true;
}

/**
 * Cast over DLNA: hand the renderer the file itself. No ladder: a renderer is the television's own
 * player. The one thing prepared is sound the set may have no decoder for (`dlna-sound.ts`), which
 * it would play in silence and not report: the film goes as a copy with that track as AC-3.
 */
async function castOverDlna(
  device: TvDevice,
  src: string,
  keep: boolean,
  mine: number,
  title: string | null,
  admitted: Admitted,
): Promise<boolean> {
  const renderer = device.dlna;
  if (!renderer) return false;
  if (isNetworkSource(src)) {
    showOsd(t('cast.local_only'));
    return false;
  }

  // Also when the queue leaves a Cast session: the receiver is let go first.
  if (!keep || cast.transport !== 'dlna') {
    if (keep) {
      await leaveTransport('dlna');
      if (!live(mine)) return false;
    }
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      await dlnaConnect({ device: renderer });
    } catch (e) {
      console.warn('dlna_connect failed:', e);
      if (!live(mine)) return false;
      if (keep) await endCast({ osd: t('cast.err_unreachable'), resumeLocal: true });
      else showOsd(t('cast.err_unreachable'));
      return false;
    }
    if (!live(mine)) return false;
    // A queue advance finds mpv paused by the session.
    if (!keep) session.resumeUnpaused = !player.paused;
  }

  cast.transport = 'dlna';
  suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.state = 'loading';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;

  const hidden = isPrivatePath(src);
  session.castTitle = hidden ? null : title;
  session.dlnaPath = src;

  // The copy with re-encoded sound is made while local playback goes on. A file just opened is
  // named before its tracks arrive, so they are waited for a short while: a film with DTS must not
  // go as it is for want of a list.
  for (let waited = 0; stillOn(admitted) && player.tracksOf !== admitted.path && waited < 2000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!live(mine)) return false;
  const codecs = dlnaSoundFor(device);
  // This start's file, and that load of it: the waits are long, and a file mpv opens meanwhile must
  // not be paused, positioned or given a subtitle on its account. Such a start ends the session and
  // touches nothing local.
  const onOpened = () => stillOn(admitted);
  const leftFile = async (): Promise<false> => {
    // The queue's advance opened that file: it carries the session.
    if (castFollowing()) return false;
    await endCast({ osd: t('cast.err_load'), resumeLocal: false });
    return false;
  };
  if (!onOpened()) return leftFile();
  // The copy the queue's previous file played: let go once the television has the new one, or once
  // the session ends without it.
  let replaced: { path: string; hidden: boolean } | null = null;
  if (codecs.length) {
    cast.state = 'preparing';
    // An end meanwhile leaves a fresh start's film playing; the queue's next file resumes at its
    // own place.
    handOver(keep ? 'queued' : 'local', admitted);
    let copy: string | null;
    try {
      // A file opened while the queue moves does not end the session by itself.
      copy = await prepareDlnaSound(src, codecs, hidden, () => live(mine) && onOpened());
    } catch (e) {
      console.warn('dlna sound copy failed:', e);
      // Canceled or overtaken: whoever did that has spoken.
      if (live(mine) && !onOpened()) return leftFile();
      if (live(mine)) {
        await startFailed(keep, String(e).includes('no_space') ? t('cast.dlna_sound_no_space') : t('cast.prepare_failed'));
      }
      return false;
    }
    if (!live(mine) || !onOpened()) {
      // Nothing else will forget a private copy.
      if (copy) dropPrepared(copy, hidden);
      // The newest start, with mpv on another file: the session ends, the television not told it.
      return live(mine) ? leftFile() : false;
    }
    // The host found nothing to re-encode: the original goes, and refusals are filed under its own
    // container.
    if (!copy) {
      servedAsIs.add(asIsKey(src, codecs));
      if (admitted.path) servedAsIs.add(asIsKey(admitted.path, codecs));
    }
    if (copy) {
      session.dlnaPath = copy;
      replaced = recordPrepared(copy, hidden, true);
    }
    cast.state = 'loading';
    cast.time = player.timePos;
  }

  try {
    // The file mpv left is not paused for this load.
    if (!onOpened()) return leftFile();
    await setProperty('pause', true).catch(() => {});
    // Paused for a television that does not have it yet: an end resumes this file at its own place.
    handOver('queued', admitted);
    if (!live(mine)) return false;
    if (!onOpened()) return leftFile();
    session.loadStartedAt = Date.now();
    session.dlnaSubPath = dlnaSubtitle();
    try {
      const mime = await dlnaLoad({
        path: session.dlnaPath,
        position: player.timePos,
        title: hidden ? null : title,
        hidden,
        subtitle: session.dlnaSubPath,
      });
      if (live(mine)) {
        noteMime(mime);
        // The renderer's clock is now the one an end hands back.
        session.handover = null;
      }
    } catch (e) {
      console.warn('dlna_load failed:', e);
      if (!live(mine)) return false;
      // A subtitle picked meanwhile took the renderer over: the session goes on with that load.
      if (loadSuperseded(String(e))) {
        startPoll();
        return true;
      }
      // The renderer turned the file down during the hand-over: the same way out as when the poll
      // sees it.
      const refusal = dlnaRefusal(String(e));
      if (refusal) {
        noteRefusal(refusal.phase, refusal.mime);
        if (await fallbackToCast('refused')) return cast.active;
      }
      if (live(mine)) await endCast({ osd: t('cast.err_load'), resumeLocal: true });
      return false;
    }
    if (!live(mine)) return false;
    startPoll();
    return true;
  } finally {
    if (replaced) dropPrepared(replaced.path, replaced.hidden);
  }
}

/**
 * Cast over AirPlay: the system's player, the system's list of receivers. The session starts before
 * there is a television: `airplay_open` plays the URL muted alongside mpv and opens the list beside
 * the row (`anchor`), and the session is 'connecting' until the poll sees the route go external,
 * which is when mpv stands down. A list closed without a pick and a television with AirPlay off
 * look identical, and end as the host's `not_started`.
 *
 * `keep`: the queue following on a live route, a new item on the same player and no list.
 */
export async function castOverAirPlay(anchor: Anchor | null, keep = false): Promise<boolean> {
  if (!IS_MAC) return false;
  if (!keep) fellBack = false;
  // In charge from here: a start still waiting for another device ends where it is.
  const mine = beginAttempt();
  await endSettled();
  if (!live(mine)) return false;
  const path = player.filePath;
  if (!path) return false;
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if ('refuse' in resolved) {
    showOsd(resolved.refuse);
    return false;
  }
  // AVPlayer would play a stretch that has not arrived as silence and black: nothing turns its
  // requests into piece priority.
  if ('stream' in resolved) {
    showOsd(t('cast.airplay_stream'));
    return false;
  }
  const src = resolved.src;
  if (isNetworkSource(src)) {
    showOsd(t('cast.local_only'));
    return false;
  }
  const verdict = await airplayVerdict(src, path);
  // Another file opened while the verdict waited for this one's tracks.
  if (!live(mine) || player.filePath !== path) return false;
  if (verdict.kind === 'refuse') {
    showOsd(verdict.reason);
    return false;
  }

  session.currentDevice = AIRPLAY_DEVICE;
  if (!keep) {
    session.resumeUnpaused = !player.paused;
    session.airplayLive = false;
    cast.deviceName = t('cast.airplay_name');
    cast.kind = 'airplay';
  }
  cast.transport = 'airplay';
  cast.active = true;
  cast.state = keep ? 'loading' : 'connecting';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;

  const hidden = isPrivatePath(src);
  let castPath = src;
  session.airplayHls = null;
  cast.airplayTracks = false;
  session.airplayFellBack = false;
  session.airplayKind = pictureKind(player.videoW, player.videoH, player.sourceTransfer);
  // HLS where it buys tracks or subtitles and the receiver is not known to refuse this kind of
  // picture; the copy otherwise. A sound file has no picture to cut a rendition against.
  const worth = !soundOnly(player) && hlsWorthIt(tracksPlan(player.audioTracks, player.subTracks));
  const hls = !soundOnly(player) && wantsHls(airplayMode(), worth, airplayRefusals(), session.airplayReceiver, session.airplayKind);
  // The copy because this receiver refused before: said as the fallback says it.
  cast.notice = !hls && worth && airplayMode() === 'auto' ? t('cast.airplay_original_note') : null;
  let replaced: { path: string; hidden: boolean } | null = null;
  if (hls || verdict.kind === 'prepare' || airplayNeedsCopy()) {
    if (!keep) cast.state = 'preparing';
    const alive = () => cast.active && live(mine);
    let rendition: Awaited<ReturnType<typeof prepareAirPlayHls>> | null = null;
    try {
      if (hls) {
        rendition = await prepareAirPlayHls(src, alive);
        castPath = rendition.dir;
      } else {
        castPath = await prepareAirPlayCopy(src, undefined, alive);
      }
    } catch (e) {
      console.warn('airplay prepare failed:', e);
      if (alive()) await startFailed(keep, t('cast.prepare_failed'));
      return false;
    }
    if (!alive()) {
      // A private copy does not stay in the cache, nor a rendition nobody registered.
      if (rendition) dropRendition(rendition.dir);
      else if (castPath !== src) dropPrepared(castPath, hidden);
      return false;
    }
    if (rendition) adoptAirPlayHls(rendition.ids);
    else replaced = recordPrepared(castPath, hidden, true);
    if (!keep) cast.state = 'connecting';
  }

  try {
    if (keep) {
      await airplayReplace({ path: castPath, position: player.timePos, hidden: copyIsPrivate(castPath, hidden) });
      if (!live(mine)) return false;
      session.loadStartedAt = Date.now();
    } else {
      // Up until "playing on" from the poll, or whatever ends the session.
      showOsd(t('cast.airplay_pick'), { sticky: true });
      await airplayOpen({ path: castPath, position: player.timePos, hidden: copyIsPrivate(castPath, hidden), anchor });
    }
    if (!live(mine)) return false;
    if (session.airplayHls) await airplaySelect(airplaySelection());
  } catch (e) {
    // A load of a session already replaced or ended: the newer one owns the player and the route.
    if (!live(mine)) return false;
    console.warn('airplay open failed:', e);
    const key = String(e) === 'picker_unavailable' ? 'cast.airplay_unavailable' : 'cast.err_load';
    await endCast({ osd: t(key), resumeLocal: true });
    return false;
  } finally {
    // The queue's previous copy: replaced by this one, or named by nothing any more.
    if (replaced) dropPrepared(replaced.path, replaced.hidden);
  }
  if (!live(mine) || !cast.active) return false;
  startPoll();
  return true;
}

function startPoll() {
  stopPoll();
  session.pollTimer = setInterval(() => void poll(), POLL_MS);
}

async function poll() {
  // During a handover the television keeps reporting the finished file as ended, which would jump
  // several episodes. And one poll at a time: two would both act on one "stopped".
  if (!cast.active || session.advancing || session.polling) return;
  session.polling = true;
  try {
    await pollOnce(session.attempt);
  } finally {
    session.polling = false;
  }
}

async function pollOnce(mine: number) {
  const status = await transportStatus<CastStatusMsg>(cast.transport).catch(() => null);
  if (!status || !cast.active || !live(mine)) return;
  noteSession(status);
  if (session.conversion) {
    const converting = await castConvertStatus().catch(() => null);
    if (!live(mine)) return;
    if (converting?.info) noteConversion(converting.info, converting.speed);
  }

  cast.state = status.state;
  // A DLNA conversion's clock counts from where its stream begins.
  cast.time = status.time + session.convertOffset;
  if (session.conversion) cast.duration = session.conversion.duration;
  else if (status.duration > 0) cast.duration = status.duration;
  cast.volume = status.volume;
  cast.muted = status.muted;
  cast.volumeKnown = status.volume_known;
  cast.volumeFixed = status.volume_fixed;
  if (status.device) cast.deviceName = status.device;
  feedLink(status.link, (status.reported ?? status.time) + session.convertOffset, status.reported_ago === undefined ? 0 : status.reported_ago);
  if (cast.transport === 'airplay') {
    // The handover: the route is external, so the television plays and mpv stands down.
    if (!session.airplayLive && ['playing', 'paused', 'buffering'].includes(status.state)) {
      session.airplayLive = true;
      session.loadStartedAt = Date.now();
      suspendThumbs(true);
      await setProperty('pause', true).catch(() => {});
      if (!live(mine)) return;
    }
    // macOS does not say which receiver was chosen, but it fetches from us: the host names the
    // address from the set's Bonjour announcement, and a row with that address is the fallback.
    const tv = status.peer ? cast.tvs.find((d) => d.ip === status.peer) : undefined;
    if (tv && !status.device) cast.deviceName = tv.name;
    if (tv) cast.kind = deviceKind(tv);
    const receiver = status.device ?? tv?.name ?? null;
    if (receiver) session.airplayReceiver = receiver;
    // A receiver that refuses the rendition fetches its master and nothing after it.
    if (session.airplayLive && session.airplayHls && !session.airplayFellBack) {
      const known = !!(session.airplayReceiver && airplayRefusals()[session.airplayReceiver]?.[session.airplayKind]);
      if (known || hlsRefused(Date.now() - session.loadStartedAt, status.fetches)) {
        await airplayFallback(known);
        return;
      }
    }
  }

  switch (status.state) {
    case 'playing':
    case 'paused':
      if (!sawPlayback) {
        sawPlayback = true;
        // Replaces the sticky "connecting" popup — the success exit path.
        showOsd(t('cast.casting_on', { name: cast.deviceName ?? '' }));
      }
      break;
    case 'ended': {
      // A DLNA renderer that stops before it ever played failed to start the film; it reports both
      // as ended.
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // mpv sits paused on the file it handed over, so the queue advances only from here.
      if (await castAdvance(1, { auto: true })) return;
      // The next entry's start may have ended the session with its own reason, or something newer
      // has it.
      if (!cast.active || !live(mine)) return;
      // The next entry waits for its torrent, which a television is not kept waiting for.
      const next = playlist.autoAdvance ? neighbor(1) : null;
      await endCast({ osd: t(next && opensApart(next.path) ? 'queue.not_on_tv' : 'cast.ended'), resumeLocal: true, resumePaused: true });
      return;
    }
    case 'stopped':
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // Stopped from the TV side (or another sender took the device over).
      await endCast({ osd: t('cast.stopped'), resumeLocal: true, resumePaused: true });
      return;
    case 'error': {
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // The Mac's own player could not open the rendition: nothing is remembered about the
      // receiver, and the copy may still play.
      if (cast.transport === 'airplay' && session.airplayHls && !session.airplayFellBack && status.error === 'load_failed') {
        await airplayFallback(true);
        return;
      }
      const kind = status.error ?? 'closed';
      const key =
        kind === 'unreachable' ? 'cast.err_unreachable'
        : kind === 'launch_failed' ? 'cast.err_launch'
        : kind === 'load_failed' ? 'cast.err_load'
        // The receiver took the LOAD and said nothing for a minute (Google Cast).
        : kind === 'load_timeout' ? 'cast.err_load_timeout'
        : kind === 'not_started' ? 'cast.airplay_not_started'
        : 'cast.err_closed';
      // A television switched off mid-film: the film is not started aloud here in its place.
      await endCast({ osd: t(key), resumeLocal: true, resumePaused: kind === 'unreachable' && sawPlayback });
      return;
    }
    default:
      break;
  }

  // The firewall verdict: the LOAD accepted and no connection made to our server. No fallback:
  // Chromecast would be served by the same blocked server. AirPlay's clock starts at the handover.
  if (cast.transport === 'airplay' && !session.airplayLive) return;
  if (!sawPlayback && status.fetches === 0 && Date.now() - session.loadStartedAt > FETCH_TIMEOUT_MS) {
    await endCast({ osd: t('cast.err_firewall'), resumeLocal: true });
    return;
  }
  // **Fetched and still not playing**: a black screen that neither transport reports.
  if (!sawPlayback && status.fetches > 0 && Date.now() - session.loadStartedAt > START_TIMEOUT_MS) {
    if (cast.transport === 'dlna' && (await fallbackToCast('silent'))) return;
    await endCast({ osd: t('cast.stuck'), resumeLocal: true });
  }
}

/**
 * Move the session to the neighboring queue entry and keep casting. mpv opens the file first and
 * stays paused on it, because tracks, chapters, the storyboard and the handback all read mpv. Then
 * it goes over the **live** session: a reconnect would blank the television. `auto` is the
 * end-of-file caller, which respects the auto-advance preference.
 */
export async function castAdvance(
  offset: number,
  opts: { auto?: boolean } = {},
): Promise<boolean> {
  if (opts.auto && !playlist.autoAdvance) return false;
  const entry = neighbor(offset);
  // `neighbor` wraps under repeat-all: re-casting the file that just finished is a legitimate
  // repeat.
  if (!entry) return false;
  return castFollow(entry);
}

/// Hand a specific queue entry to the live session.
export async function castFollow(entry: PlaylistEntry): Promise<boolean> {
  const device = session.currentDevice;
  if (!device || !cast.active) return false;
  // A plugin's film is not handed to a television.
  if (isPluginRef(entry.path)) return false;
  // Finding a torrent may take longer than a television waits.
  if (opensApart(entry.path)) {
    showOsd(t('queue.not_on_tv'));
    return false;
  }

  // mpv's current load: only it tells the same path opened again (repeat-all on one entry) from the
  // file that just finished.
  const before = frameStepLoadToken();
  const loadsBefore = player.fileLoads;
  const same = entry.path === player.filePath;
  // A disconnect or another start takes the next attempt number, and this hand-over stops. A move
  // still under way gives way to this one: two finishing would leave the television on one file and
  // mpv on the other.
  const overtook = cast.following > 0;
  const mine = overtook ? beginAttempt() : session.attempt;
  session.advancing++;
  cast.following++;
  try {
    const opened = await playEntry(entry);
    if (!live(mine)) return false;
    // mpv refused to open it: the file it has stays paused for the television. If this move
    // overtook another, mpv may already be on that one's file, so the session ends there.
    if (!opened) {
      if (overtook && cast.active) await endKept(t('cast.err_load'));
      return false;
    }
    // Everything below reads mpv's properties, so it must be on the new file, track list included
    // (`tracksOf`): the previous file's dub would refuse a file that has none. The same path is
    // told apart by its load; `file-loaded` as well, since mpv may coalesce the `path` change away.
    const reloaded = () => player.fileLoads !== loadsBefore || frameStepLoadToken() !== before;
    const arrived = () => {
      const path = player.filePath;
      return path === entry.path && (!same || reloaded()) && player.duration > 0 && player.tracksOf === path;
    };
    const deadline = Date.now() + FOLLOW_TIMEOUT_MS;
    while (!arrived() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60));
      if (!live(mine)) return false;
    }
    // What mpv describes may still be the previous episode: nothing of it goes to the television.
    if (!arrived()) {
      if (live(mine) && cast.active) await endCast({ osd: t('cast.follow_timeout'), resumeLocal: false });
      return false;
    }
    await setProperty('pause', true).catch(() => {});
    if (!live(mine) || !cast.active) return false;
    // A new item of the session: the report describes it, not the previous one.
    noteNextItem();
    nextLink();
    // The next file may fall back by itself, even after the previous one did.
    fellBack = false;
    // A start that fails without ending the session would leave the television on the previous
    // file: ended here, unless something newer has the session.
    const child = session.attempt + 1;
    const ok = await castCurrentFile(device, { keepSession: true });
    if (!ok && live(child) && cast.active) await endKept(t('cast.err_load'));
    return ok;
  } finally {
    session.advancing = Math.max(0, session.advancing - 1);
    cast.following = Math.max(0, cast.following - 1);
  }
}


/// True while the session is moving itself to another queue entry. The page ends a cast whenever a
/// file is opened, and this one must not.
export function castFollowing(): boolean {
  return session.advancing > 0;
}

/// How long mpv has to land on the next entry before the session ends.
const FOLLOW_TIMEOUT_MS = 8000;

/**
 * The renderer took the file and could not play it: go round by the Cast ladder or, where nothing
 * else can take it, end the session with the real reason and offer the conversion for a picture it
 * takes. The container is remembered as refused for this device for this run, so the rest of the
 * season does not repeat the attempt.
 */
async function fallbackToCast(reason: 'refused' | 'silent'): Promise<boolean> {
  const device = session.currentDevice;
  const src = session.castSrcPath;
  if (!device || !src || fellBack) return false;
  fellBack = true;
  // The file the renderer refused: the offer after the session ends is about this one only.
  const file = player.filePath;
  // No further poll reads the same failure while this one answers it.
  stopPoll();
  const mine = session.attempt;
  // Filed under what the renderer was sent: a Matroska copy refused says nothing of the original's
  // container.
  const served = extensionOf(session.dlnaPath ?? src);
  dlnaRefused.add(refusedKey(device, served));

  const verdict = device.cast ? await castVerdict(src) : null;
  // Ended or replaced meanwhile: whoever did that has spoken.
  if (!live(mine)) return true;
  if (!verdict || verdict.kind === 'refuse') {
    console.warn(`cast: DLNA ${reason}, and no other transport takes the file`);
    const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
    const convertible = verdict?.kind === 'refuse' ? !!verdict.convert : (await conversionLimit()) === null;
    if (!live(mine)) return true;
    const why = cannotOpenText(video, served);
    // `endCast` takes the next attempt number before its first wait; anything newer than that keeps
    // the offer away.
    const ended = session.attempt + 1;
    await endCast({ osd: why, resumeLocal: true });
    if (convertible && live(ended)) await offerConversion(device, why, false, file, { why: ['refused'], container: served });
    return true;
  }

  console.warn(`cast: DLNA ${reason}, falling back to Chromecast`);
  await dlnaDisconnect().catch(() => {});
  if (!live(mine)) return true;
  showOsd(t(reason === 'silent' ? 'cast.dlna_silent' : 'cast.dlna_refused'), { sticky: true });
  lastFailure = null;
  // The start below takes the next attempt number; anything newer has spoken.
  const child = session.attempt + 1;
  const ok = await castCurrentFile(device, { forceTransport: 'cast' });
  // A start that failed without ending the session is ended here with what it said.
  if (!ok && live(child) && cast.active) await endCast({ osd: lastFailure ?? t('cast.dlna_refused_failed'), resumeLocal: true });
  return true;
}

/// What the last failed Cast start told the viewer, for the fallback to end the session with.
let lastFailure: string | null = null;

/// A start that cannot go on, with why. A live session the queue moved on from ends with it, so the
/// television is not left playing the previous file.
async function cannotStart(keep: boolean, reason: string): Promise<false> {
  if (keep && cast.active) await endKept(reason);
  else showOsd(reason);
  return false;
}

/// End a live session the queue moved on from, leaving the file open here at its own place and
/// playing again if the film was before the session. False: something newer had the session by
/// then.
async function endKept(reason: string): Promise<boolean> {
  const file = player.filePath;
  const resume = session.resumeUnpaused;
  // The load the queue paused for the television: another opened since is not this end's to resume.
  const of = session.handoverOf;
  // `endCast` takes the next attempt number before its first wait.
  const ended = session.attempt + 1;
  await endCast({ osd: reason, resumeLocal: false });
  if (!live(ended)) return false;
  if (resume && file && player.filePath === file && (!of || stillOn(of))) await setProperty('pause', false).catch(() => {});
  return true;
}

/// A start that failed once it had the session. A fresh one never took local playback over; the
/// queue's is ended as `endKept` ends it.
async function startFailed(keep: boolean, reason: string): Promise<void> {
  if (keep) await endKept(reason);
  else await endCast({ osd: reason, resumeLocal: false });
}

/**
 * What the television is told the film is called, read with the path a start admitted, before its
 * first wait and never after one: a file the player reaches meanwhile may be private. Null for a
 * private source, and when the player is not on `path` any more.
 */
export function receiverTitle(path: string): string | null {
  if (player.filePath !== path || isPrivatePath(path)) return null;
  // Right after a switch `mediaTitle` can still be the previous file's.
  return player.mediaTitle && player.mediaTitleOf === path ? player.mediaTitle : displayName(path);
}

// ---- Converting the picture.

/**
 * What made the conversion necessary, as `convert-memory.ts` remembers it; nothing about the file's
 * name. `null` for a device with no transport for a conversion.
 */
async function signatureOf(device: TvDevice, why: ConvertSignature['why'], container: string): Promise<ConvertSignature | null> {
  const target = convertTarget(device);
  if (!target) return null;
  // With several pictures in the file the conversion may encode another than mpv plays
  // (`convert.rs`), so the size is unknown: asked about, and never remembered.
  const several = player.tracksOf === player.filePath && player.pictureTracks > 1;
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  const width = several ? null : await dimension('video-params/w');
  const height = several ? null : await dimension('video-params/h');
  return convertSignature(why, video, container, target, width, height);
}

/// One side of the picture, or `null` when unknown: 0 would be the smallest size class.
async function dimension(name: string): Promise<number | null> {
  const value = await getProperty(name, 'int64').catch(() => null);
  const n = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The refusals a Cast start of `src` answers to, the one it is remembered under first: the
 * renderer's, when it already failed this container in this run, and the receiver's codec. A
 * remembered yes is matched under either.
 */
function castWhys(device: TvDevice, src: string): ConvertSignature['why'][] {
  return device.dlna && dlnaRefused.has(refusedKey(device, dlnaDeliveryExt(device, src))) ? ['refused', 'codec'] : ['codec'];
}

/// Whether a remembered yes covers the file open now under any of `whys`.
async function rememberedFor(device: TvDevice, whys: readonly ConvertSignature['why'][], container: string): Promise<boolean> {
  for (const why of whys) {
    const signature = await signatureOf(device, why, container);
    if (signature !== null && conversionAllowed(device, signature)) return true;
  }
  return false;
}

/**
 * Whether the queue may carry the session's conversion on without asking. A yes in the dialog
 * covers the rest of its cast; one that began from a remembered answer covers only what that answer
 * does.
 */
async function withinRemembered(device: TvDevice, whys: readonly ConvertSignature['why'][], container: string): Promise<boolean> {
  if (!session.convertRemembered) return true;
  return rememberedFor(device, whys, container);
}

/**
 * "Convert for the TV?", offered for a device with a transport for it on a machine with a hardware
 * encoder. `speak`: the reason goes on the OSD too, when nothing else said it. `kind`: what raised
 * it; an answer remembered for it starts the conversion without a question.
 */
async function offerConversion(
  device: TvDevice,
  reason: string,
  speak: boolean,
  file: string | null | undefined,
  kind: { why: readonly ConvertSignature['why'][]; container: string },
): Promise<boolean> {
  const path = player.filePath;
  const target = convertTarget(device);
  // `file`: what the reason is about, when the offer comes after a wait.
  if (!path || (file !== undefined && file !== path)) return false;
  const mine = session.attempt;
  const encoder = target ? await castConvertEncoder().catch(() => null) : null;
  // Another start, or another file, while the encoder was looked for: the question is stale.
  if (!live(mine) || player.filePath !== path) return false;
  if (!target || !encoder) {
    showOsd(target ? `${reason}. ${t('cast.convert_no_encoder')}` : reason);
    return false;
  }
  // Remembered under the first of the refusals that raised it.
  const signature = await signatureOf(device, kind.why[0], kind.container);
  if (!live(mine) || player.filePath !== path || !signature) return false;
  const allowed = await rememberedFor(device, kind.why, kind.container);
  if (!live(mine) || player.filePath !== path) return false;
  cast.offer = { device, reason, target, path, signature };
  // Allowed before: no question. `acceptConversion` leaves the dialog up when it cannot go ahead.
  if (allowed) return acceptConversion(null, true);
  if (speak) showOsd(reason);
  return false;
}

/// The viewer said yes: a session over the conversion of the file it was asked about, and nothing
/// if the player has moved on, which is said. `remember`: the scope of "don't ask again", or
/// `null`. `remembered`: no question was asked.
export async function acceptConversion(remember: ConvertScope | null = null, remembered = false): Promise<boolean> {
  const offer = cast.offer;
  if (!offer) return false;
  const stale = () => {
    if (offer.path === player.filePath) return false;
    showOsd(t('cast.convert_stale'));
    return true;
  };
  // First: an offer for another file is dropped, whatever the file open now has selected.
  if (stale()) {
    cast.offer = null;
    return false;
  }
  // The offer stays, for the viewer to pick one of the film's own tracks and accept again.
  if (selectedConvertAudio() === null) {
    showOsd(t('cast.convert_external_audio'));
    return false;
  }
  cast.offer = null;
  if (remember) allowConversion(offer.device, offer.signature, remember);
  // A live session's connection is used when it is the one the conversion goes over.
  const over = offer.target === 'ts' ? 'dlna' : 'cast';
  const same = cast.active && session.currentDevice === offer.device && cast.transport === over;
  // The session ended here left mpv paused: the new one hands back to what was before it.
  const resumeUnpaused = cast.active ? session.resumeUnpaused : undefined;
  if (cast.active && !same) {
    // `endCast` takes the next attempt number before its first wait; anything newer overrides this
    // answer.
    const ended = session.attempt + 1;
    await endCast({ osd: t('cast.converting'), resumeLocal: false });
    if (!live(ended)) return false;
    // The file may have changed while the session ended; `castConverted` reads the one open now.
    if (stale()) return false;
  }
  return castConverted(offer.device, offer.target, same, { resumeUnpaused, offered: offer.path, remembered });
}

/// The selected sound track as a conversion asks for it: the film's first when none is selected,
/// `null` for a dub from a separate file.
function selectedConvertAudio(): number | null {
  const selected = player.audioTracks.find((track) => track.selected);
  return selected ? convertAudioIndex(player.audioTracks, selected) : 0;
}

/// The viewer said no; the player stays as it was.
export function declineConversion(): void {
  cast.offer = null;
}

/// The session no longer plays a conversion: its encoder stops.
async function clearConversion(): Promise<void> {
  const had = session.conversion !== null || cast.converting;
  session.conversion = null;
  session.convertRemembered = false;
  session.convertOffset = 0;
  session.convertSeek = null;
  session.convertOf = null;
  cast.converting = false;
  cast.notice = null;
  if (had) await castConvertStop().catch(() => {});
}

/// The running conversion begun again at `time`: a DLNA seek, or another sound track.
export async function restartConversion(time: number, audioIndex?: number): Promise<boolean> {
  const device = session.currentDevice;
  const target = session.conversion?.target;
  if (!device || !target || !cast.active || !restartsItsFile()) return false;
  return castConverted(device, target, true, { at: time, audioIndex: audioIndex ?? session.convertAudioAsked, paused: pausedThrough() });
}

/// Whether a restart would convert the file the conversion was begun for. Not while the queue is
/// moving the session, nor once mpv has another file, which has not been through the queue's own
/// check (`withinRemembered`, the offer).
function restartsItsFile(): boolean {
  return !session.advancing && session.convertOf !== null && player.filePath === session.convertOf;
}

/// Whether the television is to stand paused once a restarted conversion plays.
function pausedThrough(): boolean {
  return cast.paused || (cast.state === 'loading' && session.pauseAfterLoad);
}

/**
 * Cast over the conversion: the picture re-encoded here while the television plays it, from the
 * local playhead (`src-skathi/src/cast/convert.rs`). HLS for Cast, one MPEG-TS for DLNA. `keep`:
 * the queue or a DLNA seek inside a live session, with no new connection. Every exit path replaces
 * the sticky popup.
 */
async function castConverted(
  device: TvDevice,
  target: 'hls' | 'ts',
  keep: boolean,
  opts: { at?: number; audioIndex?: number; paused?: boolean; resumeUnpaused?: boolean; offered?: string; remembered?: boolean } = {},
): Promise<boolean> {
  const mine = beginAttempt();
  session.convertAttempt = mine;
  session.pauseAfterLoad = opts.paused === true;
  await endSettled();
  if (!live(mine)) return false;
  const path = player.filePath;
  // Read with the path, before the next wait: see `receiverTitle`.
  const title = path ? receiverTitle(path) : null;
  // An accepted offer is for the file it was made for.
  if (opts.offered !== undefined && opts.offered !== path) {
    showOsd(t('cast.convert_stale'));
    return false;
  }
  if (!path) return false;
  // Which answer began it decides how far the queue may carry it (`withinRemembered`). Set after
  // the previous session has settled and before anything can begin this one again; a restart keeps
  // it.
  if (opts.offered !== undefined) session.convertRemembered = opts.remembered === true;
  // A restart keeps the track the conversion carries. A dub beside the film is refused, never
  // swapped.
  const audioIndex = opts.audioIndex ?? selectedConvertAudio();
  if (audioIndex === null) return cannotStart(keep, t('cast.convert_external_audio'));
  session.convertAudioAsked = audioIndex;
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if (!('src' in resolved)) return cannotStart(keep, 'refuse' in resolved ? resolved.refuse : t('cast.convert_incomplete'));
  const src = resolved.src;
  const dlna = target === 'ts';
  // It is already the last rung.
  fellBack = true;
  // The renderer reports the old stream stopping, which is not the end of the session.
  if (keep) stopPoll();
  session.currentDevice = device;
  cast.kind = deviceKind(device);

  if (!keep) {
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      if (dlna) await dlnaConnect({ device: device.dlna });
      else await castConnect({ device: device.cast });
    } catch (e) {
      console.warn('convert connect failed:', e);
      if (!live(mine)) return false;
      showOsd(t('cast.err_unreachable'));
      // Accepted in place of a live session, which left mpv paused: with no session after all, the
      // film goes on if it was playing.
      if (opts.resumeUnpaused && player.filePath === path) await setProperty('pause', false).catch(() => {});
      return false;
    }
    if (!live(mine)) return false;
    // A session this one replaced paused mpv itself.
    session.resumeUnpaused = opts.resumeUnpaused ?? !player.paused;
  }
  cast.transport = dlna ? 'dlna' : 'cast';
  if (dlna) suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.converting = true;
  cast.state = keep && cast.remote ? 'loading' : 'preparing';
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;
  // DLNA cannot seek a stream that is being made: a seek begins it again at the target. Set before
  // the first wait and kept through a restart, so a second seek begins yet another rather than
  // reaching the renderer raw, on a clock that counts from where the stream begins. Bound to this
  // file (`restartsItsFile`).
  session.convertOf = path;
  session.convertSeek = dlna
    ? (time) => {
        // The playhead moves only with a restart: a seek refused leaves it where the television is.
        if (!restartsItsFile()) return;
        cast.time = time;
        void castConverted(device, 'ts', true, { at: time, audioIndex: session.convertAudioAsked, paused: pausedThrough() });
      }
    : null;
  const position = opts.at ?? player.timePos;
  cast.time = position;
  noteSession({ state: cast.state, error: null, fetches: 0 });

  // The local film goes on while the first seconds are encoded. Started without a question, it says
  // why.
  showOsd(t(opts.remembered ? 'cast.converting_remembered' : 'cast.converting'), { sticky: true });
  let info;
  try {
    info = await castConvertStart({ path: src, target, position, audioIndex });
  } catch (e) {
    console.warn('convert failed:', e);
    // Superseded: whoever did that has spoken.
    if (live(mine)) await endCast({ osd: convertFailureText(String(e)), resumeLocal: true });
    return false;
  }
  if (!live(mine)) {
    // Nobody newer took the conversion over: it goes.
    if (session.convertAttempt === mine) void castConvertStop().catch(() => {});
    return false;
  }
  session.conversion = info;
  session.convertAudio = audioIndex;
  // A DLNA offset is published once the renderer has the new stream: until then its clock counts
  // from the previous one's beginning.
  if (!dlna) session.convertOffset = 0;
  cast.duration = info.duration;
  cast.notice = t(dlna ? 'cast.convert_note_dlna' : 'cast.convert_note');
  noteConversion(info, 0);

  // A file the player reached meanwhile keeps its own state.
  if (player.filePath === path) await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  cast.state = 'loading';
  cast.time = dlna ? info.start : position;
  session.loadStartedAt = Date.now();
  const hidden = isPrivatePath(src) || isPrivatePath(path);
  session.castTitle = hidden ? null : title;
  try {
    if (dlna) {
      const mime = await dlnaLoadConverted({ title: session.castTitle, hidden });
      if (live(mine)) {
        session.convertOffset = info.start;
        noteMime(mime);
      }
    } else {
      await castLoadConverted({ position, title: session.castTitle, hidden });
    }
  } catch (e) {
    console.warn('converted load failed:', e);
    if (!live(mine) || loadSuperseded(String(e))) return false;
    // The last rung: a refusal here has nowhere further to go, and the record says where it was.
    const refusal = dlnaRefusal(String(e));
    if (refusal) noteRefusal(refusal.phase, refusal.mime);
    await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;
  // The stream begins again with Play; the television stays as the viewer left it. Toggled again
  // while a command was on its way, the latest choice stands.
  let paused: boolean = false;
  while (session.pauseAfterLoad !== paused) {
    const want: boolean = session.pauseAfterLoad;
    const done = await transportControl(cast.transport, { action: want ? 'pause' : 'play', value: null }).then(
      () => true,
      (e) => {
        console.warn('convert pause failed:', e);
        return false;
      },
    );
    if (!live(mine)) return false;
    // Refused: what the television does stays the poll's to report, and the wish is not retried.
    if (!done) break;
    paused = want;
  }
  if (paused) cast.state = 'paused';
  startPoll();
  return true;
}

/// One fallback per session, or two transports that both fail would loop.
let fellBack = false;

/// A session that has not reported playback by now is not starting: the file accepted, fetched, and
/// nothing on screen. Past the few polls a renderer answers `TRANSITIONING` and a Cast receiver
/// buffers.
const START_TIMEOUT_MS = 20_000;
