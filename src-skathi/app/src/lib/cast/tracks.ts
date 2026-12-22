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

/// Whether the television refuses this sound track (`castSwitchAudio` says so): a converted stream,
/// and a Google Cast copy of a film, carry only the film's own tracks, never a dub from a separate
/// file. A sound file's external track is copied from its own file, so it is not refused. Only where
/// `castSwitchAudio` goes on to say so: a session with no source of its own (a torrent's stream)
/// switches nothing and says nothing, and the local switch keeps its own message.
export function castRefusesAudio(track: Track): boolean {
  if (!cast.remote || !session.castSrcPath || convertAudioIndex(player.audioTracks, track) !== null) return false;
  return !!session.conversion || (cast.transport === 'cast' && !soundOnly(player));
}

/**
 * Switch the TV to another audio track mid-session.
 *
 * The prepared file carries exactly one audio track, so this is a re-prepare
 * from the original source with the new track (instant when that variant is
 * already cached) and a LOAD at the TV's current position. `cast.state` is
 * deliberately left alone: the TV keeps playing the old track while ffmpeg
 * runs, and flipping to 'preparing' would hand the whole UI back to the paused
 * local player mid-cast.
 */
export async function castSwitchAudio(track: Track): Promise<void> {
  const src = session.castSrcPath;
  if (!cast.remote || !src) return;
  // A converted stream carries one sound track, the one chosen when it began, on either
  // transport: another is a conversion begun again from where the television is, with it. Never a
  // prepare, which copies the picture the television could not decode in the first place.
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
  // Over DLNA the renderer got the original file with every track in it, so the
  // choice is the television's own and ours to stay out of — re-sending the
  // file to change it would restart playback for nothing.
  if (cast.transport === 'dlna') {
    showOsd(t('cast.track_on_tv'));
    return;
  }
  if (cast.transport === 'airplay') {
    await airplaySwitch({ audio: track });
    return;
  }
  const codec = track.codec?.toLowerCase() ?? null;
  // A sound file's track is cut out into a copy of its own, whatever the file is in (`sound.ts`),
  // an external one from its own file.
  const sound = soundOnly(player) ? soundCopy(codec ?? '', 'cast', track.sampleRate ?? 0) : undefined;
  // Otherwise the prepare opens the film and nothing beside it: a dub from a separate file cannot go,
  // and the television keeps the track it has.
  const audioIndex = sound ? 0 : convertAudioIndex(player.audioTracks, track);
  if (audioIndex === null) {
    showOsd(t('cast.external_audio'));
    return;
  }
  const transcode = sound ? sound.codec !== 'copy' : !(codec && CAST_AUDIO_COPY.includes(codec));
  const channels = track.channels ?? 6;
  const hidden = isPrivatePath(src);
  // The session this switch belongs to, and what its receiver was told the film is called: a session
  // that ended or was replaced while the copy was made gets nothing of it. And the pick: a later one
  // (a track already cached, loaded while this one is still being made) is what the viewer chose.
  const mine = session.attempt;
  const turn = ++session.switchSeq;
  const overtaken = () => !cast.active || session.attempt !== mine || session.switchSeq !== turn;
  const title = session.castTitle;
  // The kind of copy is fixed now: a session that replaces this one may be HLS while this copy is an MP4.
  const progressive = !session.sessionHls;
  // No prepare is started, and no popup put up, for a switch already overtaken.
  const alive = () => !overtaken();
  try {
    // The switch follows the session's transport: an HLS session gets a fresh
    // rendition (the displaced session dir is cleaned by cast_load Rust-side),
    // a progressive one re-prepares the MP4 (cached per track).
    const prepared = session.sessionHls
      ? await prepareHls(src, transcode, audioIndex, channels, session.sessionHls === 'fmp4', alive)
      : sound
        ? await prepareSound(src, sound, track, alive)
        : await prepareForCast(src, transcode, audioIndex, channels, undefined, alive);
    if (overtaken()) {
      // Made for a session that is gone, or a switch a newer one overtook: a private copy is not left
      // in the cache, and the receiver is not given a track the viewer has already moved past.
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
      // Refused or cut off: the copy is nobody's yet, so it is let go here or it outlives the session.
      if (progressive && prepared !== session.preparedPath) dropPrepared(prepared, hidden);
      throw e;
    }
    // Not loaded, another session took over while the copy was loaded, or a newer switch's load has
    // already landed (loads go one at a time, in order, so it came after this one and is what is
    // served): the copy is not this one's to record, and a private one is let go. A newer switch
    // still preparing does not count — until it loads, this copy is the one on the receiver.
    release();
    if (!loaded || !cast.active || session.attempt !== mine || session.switchLoaded > turn) {
      if (progressive) dropPrepared(prepared, hidden);
      return;
    }
    session.switchLoaded = turn;
    // The receiver has this file now, even when the start's own load was superseded by this one.
    session.handover = null;
    // The predecessor is read now, at the commit, not before the waits: a switch that overlapped
    // this one may have recorded its own copy since. A private one it replaces is let go.
    if (progressive) recordPrepared(prepared, hidden);
    showOsd(track.parts ?? track.label);
  } catch (e) {
    console.warn('castSwitchAudio failed:', e);
    // Overtaken (a session that ended or was replaced, or a later pick) or superseded: that one speaks.
    if (overtaken() || loadSuperseded(String(e))) return;
    // The session survives on the old track; the popup must still be replaced.
    showOsd(t('cast.prepare_failed'));
  }
}

/// A subtitle picked while a television plays. Only AirPlay's HLS rendition
/// carries one there; an image subtitle cannot go, and is said so.
export async function castSwitchSub(track: Track | null): Promise<void> {
  // A converted picture carries no subtitle, and the file the television could not decode is not
  // sent again to give it one.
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
 * A subtitle picked in the player while a DLNA renderer plays. An external
 * one is news to the television, so the file goes again with it, from where
 * the television is — the one way to tell a renderer about a subtitle is the
 * metadata of a load. Anything else is the television's own to switch: the
 * file's subtitles are in its menu already, and so is turning them off.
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
  // The session this reload belongs to: a reply that arrives after the queue (or anything else)
  // started another one says nothing about it.
  const mine = session.attempt;
  session.dlnaSubPath = next;
  // The load begins with a Stop, and the poll must not read that as the
  // viewer stopping the film — the same guard as moving to the next episode. Counted: a reload
  // overtaken by another must not lift it while that one still sends its Stop.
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
