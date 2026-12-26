/**
 * Now Playing on macOS and the System Media Transport Controls on Windows: the
 * entry with the title and the progress, the media keys, a headset's buttons,
 * and the pause AirPods send when they leave the ears.
 *
 * The system extrapolates the position from the rate, so a report goes out only
 * when a fact changes or the position is more than `DRIFT_S` off. Commands are
 * answered by the verbs in `playback`, so they reach a television too.
 *
 * mpv's own integrations stay off (`input-media-keys=no`, `media-controls=no`):
 * under libmpv the macOS one never learns what is playing, and the Windows one
 * is a second entry whose buttons never reach a television.
 */

import { demo } from './demo.svelte';
import { type NowPlaying, type RemoteCommand, listsNowPlaying, nowPlayingSet, nowPlayingStart, onRemoteCommand } from '$host/now-playing';

import { APP_NAME } from './app-name';
import { audioScreen } from './audio-screen.svelte';
import { cast, castPrivacy } from './cast.svelte';
import { isPrivatePath } from './history.svelte';
import { nowPlayingVeiled } from './now-playing-veil';
import { advance, playback, seekFraction, togglePause } from './playback.svelte';
import { playlist } from './playlist.svelte';
import { isNetworkSource, player } from './player.svelte';

/// How far the position may stray from the system's extrapolation before it is
/// reported again: wider than a long film's clock drift.
const DRIFT_S = 1.5;
/// The same on pause, where nothing is extrapolated: the last small steps of a slow drag count.
const PAUSED_DRIFT_S = 0.1;

/// The last report, with the clock it was made on, for the extrapolation.
let sent: (NowPlaying & { at: number }) | null = null;

function report(info: NowPlaying) {
  sent = { ...info, at: performance.now() };
  void nowPlayingSet({ info }).catch((e) => console.warn('now_playing_set failed:', e));
}

/// How fast the position moves while not on pause. A television plays at 1× whatever mpv's speed,
/// and a stream that ran out of data stands still without being paused.
function clockRate(): number {
  if (playback.remote) return cast.busy ? 0 : 1;
  return player.stalled ? 0 : player.speed;
}

function onRemote({ command, position }: RemoteCommand) {
  switch (command) {
    case 'pause':
      if (!playback.paused) togglePause();
      break;
    case 'play':
      if (playback.paused) togglePause();
      break;
    case 'toggle':
      togglePause();
      break;
    case 'next':
      advance(1);
      break;
    case 'previous':
      advance(-1);
      break;
    case 'seek':
      if (position !== undefined && playback.duration > 0) {
        seekFraction((position / playback.duration) * 100);
      }
      break;
  }
}

/// The listener is installed before the native side is asked to send any
/// command. A no-op on a system without a listing to give.
export function initNowPlaying() {
  if (!listsNowPlaying) return;

  $effect(() => {
    const unlisten = onRemoteCommand((command) => onRemote(command));
    void nowPlayingStart().catch((e) => console.warn('now_playing_start failed:', e));
    return () => unlisten();
  });

  $effect(() => {
    // A demo is not something the system should offer to pause or name.
    if (!player.hasFile || demo.on) {
      if (sent?.playing !== false) {
        report({
          playing: false,
          title: '',
          duration: 0,
          position: 0,
          rate: 0,
          paused: true,
          next: false,
          previous: false,
          audio: false,
          artist: null,
          album: null,
          artwork: null,
        });
      }
      return;
    }
    const paused = playback.paused;
    // A private file on a television: no title, no tags, no cover (`now-playing-veil.ts`).
    // The session's paths are not reactive; the position this effect reads brings them round
    // within a second, and they are cleared only after the disconnect.
    const privacy = castPrivacy();
    const veiled = nowPlayingVeiled(
      privacy.casting,
      [player.filePath, ...privacy.paths],
      isPrivatePath,
      privacy.unknown,
    );
    const tags = audioScreen.on && !veiled;
    const info: NowPlaying = {
      playing: true,
      title: veiled ? APP_NAME : player.displayTitle,
      duration: playback.duration,
      position: playback.position,
      rate: paused ? 0 : clockRate(),
      paused,
      next: playlist.hasNext,
      previous: playlist.hasPrevious,
      audio: audioScreen.on,
      artist: tags ? audioScreen.tags.artist : null,
      album: tags ? audioScreen.tags.album : null,
      artwork: tags && !isNetworkSource(player.filePath) ? player.filePath : null,
    };
    const last = sent;
    if (last?.playing) {
      const expected = last.position + ((performance.now() - last.at) / 1000) * last.rate;
      const same =
        last.title === info.title &&
        last.duration === info.duration &&
        last.paused === info.paused &&
        last.rate === info.rate &&
        last.next === info.next &&
        last.previous === info.previous &&
        last.audio === info.audio &&
        last.artist === info.artist &&
        last.album === info.album &&
        last.artwork === info.artwork;
      if (same && Math.abs(info.position - expected) < (paused ? PAUSED_DRIFT_S : DRIFT_S)) return;
    }
    report(info);
  });
}
