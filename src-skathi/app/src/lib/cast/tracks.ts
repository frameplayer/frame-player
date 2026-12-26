/** A track picked in the player while a television plays: each transport answers it its own way. */

import { castLoad, dlnaLoad } from '$host/cast';

import { isTextSub } from '../airplay-choice';
import { isPrivatePath } from '../history.svelte';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { player, soundOnly, type Track } from '../player.svelte';
import { airplaySwitch } from './airplay';
import { dlnaRefusal, loadSuperseded } from './devices';
import { endCast } from './handback';
import { convertAudioIndex } from './conversion';
import { CAST_AUDIO_COPY } from './ladder';
import { copyIsPrivate, dropPrepared, holdLoading, inLoadOrder, prepareForCast, prepareHls, prepareSound, recordPrepared } from './prepare';
import { soundCopy } from './sound';
import { noteMime, noteRefusal } from './record';
import { restartConversion } from './session';
import { cast, session } from './state.svelte';

/// Whether the television refuses this sound track, which `castSwitchAudio` says: a converted
/// stream and a Google Cast copy of a film carry only the film's own tracks. A sound file's
/// external track is copied from its own file. A session with no source of its own (a torrent's
/// stream) says nothing, and the local switch keeps its message.
export function castRefusesAudio(track: Track): boolean {
  if (!cast.remote || !session.castSrcPath || convertAudioIndex(player.audioTracks, track) !== null) return false;
  return !!session.conversion || (cast.transport === 'cast' && !soundOnly(player));
}

/**
 * Switch the television to another audio track: a copy re-prepared with it and a LOAD at the
 * current position. `cast.state` is left alone: the old track plays on, and 'preparing' would hand
 * the interface back to the paused local player.
 */
export async function castSwitchAudio(track: Track): Promise<void> {
  const src = session.castSrcPath;
  if (!cast.remote || !src) return;
  // A converted stream carries one sound track: another is the conversion begun again. Never a
  // prepare, which copies the picture the television could not decode.
  if (session.conversion) {
    const index = convertAudioIndex(player.audioTracks, track);
    // The local switch to it stays quiet (`castRefusesAudio`), so this is what is left on screen.
    if (index === null) {
      showOsd(t('cast.convert_external_audio'));
      return;
    }
    showOsd(track.parts ?? track.label);
    await restartConversion(cast.time, index);
    return;
  }
  // The renderer has every track of the original, so the choice is the television's own.
  if (cast.transport === 'dlna') {
    showOsd(t('cast.track_on_tv'));
    return;
  }
  if (cast.transport === 'airplay') {
    await airplaySwitch({ audio: track });
    return;
  }
  const codec = track.codec?.toLowerCase() ?? null;
  // A sound file's track is cut into a copy of its own, an external one from its own file.
  const sound = soundOnly(player) ? soundCopy(codec ?? '', 'cast', track.sampleRate ?? 0) : undefined;
  // The prepare opens the film alone: a dub from a separate file cannot go.
  const audioIndex = sound ? 0 : convertAudioIndex(player.audioTracks, track);
  if (audioIndex === null) {
    showOsd(t('cast.external_audio'));
    return;
  }
  const transcode = sound ? sound.codec !== 'copy' : !(codec && CAST_AUDIO_COPY.includes(codec));
  const channels = track.channels ?? 6;
  const hidden = isPrivatePath(src);
  // The session this switch belongs to, and the pick: a session replaced or a later pick made while
  // the copy is prepared gets nothing of it.
  const mine = session.attempt;
  const turn = ++session.switchSeq;
  const overtaken = () => !cast.active || session.attempt !== mine || session.switchSeq !== turn;
  const title = session.castTitle;
  // Fixed now: a session that replaces this one may be HLS.
  const progressive = !session.sessionHls;
  // No prepare is started, and no popup put up, for a switch already overtaken.
  const alive = () => !overtaken();
  try {
    // The switch follows the session's transport; the host cleans up the rendition it displaces.
    const prepared = session.sessionHls
      ? await prepareHls(src, transcode, audioIndex, channels, session.sessionHls === 'fmp4', alive)
      : sound
        ? await prepareSound(src, sound, track, alive)
        : await prepareForCast(src, transcode, audioIndex, channels, undefined, alive);
    if (overtaken()) {
      // A private copy is not left in the cache.
      if (progressive) dropPrepared(prepared, hidden);
      return;
    }
    const secret = copyIsPrivate(prepared, hidden);
    const release = progressive ? holdLoading(prepared) : () => {};
    let loaded: boolean;
    try {
      loaded = await inLoadOrder(async () => {
        // A switch picked while this one waited for its turn goes instead: this one does not load.
        if (overtaken()) return false;
        await castLoad({
          path: prepared,
          position: cast.time,
          title: hidden ? null : title,
          hidden: secret,
          hls: session.sessionHls,
        });
        return true;
      });
    } catch (e) {
      release();
      // Refused or cut off: let go here, or the copy outlives the session.
      if (progressive && prepared !== session.preparedPath) dropPrepared(prepared, hidden);
      throw e;
    }
    // Not loaded, or a newer session or switch has the receiver: the copy is not this one's to
    // record. A newer switch still preparing does not count: until it loads, this copy is served.
    release();
    if (!loaded || !cast.active || session.attempt !== mine || session.switchLoaded > turn) {
      if (progressive) dropPrepared(prepared, hidden);
      return;
    }
    session.switchLoaded = turn;
    // The receiver has this file now, even when the start's own load was superseded by this one.
    session.handover = null;
    // The predecessor is read at the commit: a switch that overlapped this one may have recorded
    // its own copy since.
    if (progressive) recordPrepared(prepared, hidden);
    showOsd(track.parts ?? track.label);
  } catch (e) {
    console.warn('castSwitchAudio failed:', e);
    // Overtaken or superseded: that one speaks.
    if (overtaken() || loadSuperseded(String(e))) return;
    // The session survives on the old track; the popup must still be replaced.
    showOsd(t('cast.prepare_failed'));
  }
}

/// A subtitle picked while a television plays. Only AirPlay's HLS rendition carries one there; an
/// image subtitle cannot go.
export async function castSwitchSub(track: Track | null): Promise<void> {
  // A converted picture carries no subtitle.
  if (cast.remote && session.conversion) {
    if (track) showOsd(t('cast.convert_no_subs'));
    return;
  }
  if (cast.remote && cast.transport === 'dlna') {
    await dlnaSwitchSub(track);
    return;
  }
  if (!cast.remote || cast.transport !== 'airplay') return;
  if (track && !isTextSub(track)) {
    showOsd(t('cast.airplay_sub_image'));
    return;
  }
  await airplaySwitch({ sub: track });
}

/**
 * A subtitle picked while a DLNA renderer plays. An external one goes only with a load, so the file
 * is sent again from where the television is. The file's own are in the television's menu.
 */
async function dlnaSwitchSub(track: Track | null): Promise<void> {
  const src = session.castSrcPath;
  if (session.conversion) return;
  const next = track?.external && track.path && isTextSub(track) ? track.path : null;
  if (!next || !src) {
    showOsd(t('cast.sub_on_tv'));
    return;
  }
  if (next === session.dlnaSubPath) return;
  const hidden = isPrivatePath(src);
  // A reply that arrives after another session started says nothing about it.
  const mine = session.attempt;
  session.dlnaSubPath = next;
  // The load begins with a Stop, which the poll must not read as the viewer stopping the film.
  session.advancing++;
  try {
    const mime = await dlnaLoad({
      // The copy with the sound re-encoded, when the session plays one.
      path: session.dlnaPath ?? src,
      position: cast.time,
      title: hidden ? null : session.castTitle,
      hidden,
      subtitle: next,
    });
    if (session.attempt !== mine) return;
    noteMime(mime);
    // The renderer has this file now, even when the start's own load was superseded by this one.
    session.handover = null;
    showOsd(track!.parts ?? track!.label);
  } catch (e) {
    console.warn('dlna subtitle switch failed:', e);
    // A newer load (another subtitle picked, the queue) took the renderer over: nothing ended.
    if (session.attempt !== mine || loadSuperseded(String(e))) return;
    // A reload the renderer refused says so in the report, with the MIME this load offered.
    const refusal = dlnaRefusal(String(e));
    if (refusal) noteRefusal(refusal.phase, refusal.mime);
    if (cast.active) await endCast({ osd: t('cast.err_load'), resumeLocal: true });
  } finally {
    session.advancing = Math.max(0, session.advancing - 1);
  }
}
