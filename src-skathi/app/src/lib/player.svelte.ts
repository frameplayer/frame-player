/**
 * mpv's state mirrors and the commands that drive them: the public face of
 * `player/`, whose modules depend one way, `state` at the bottom, `session` at
 * the top, and never import this file. Nothing here knows about a gesture: the
 * page wires the two through `initPlayer`'s hooks.
 *
 * **The mirrors go stale** (mpv's event queue overflows under heavy seeking): a
 * toggle's target is never computed from a mirror, and the page resyncs them.
 */

export {
  AUDIO_EXTENSIONS,
  hasPicture,
  isAudioPath,
  soundOnly,
  isNetworkSource,
  isSong,
  SONG_MAX_S,
  pointAtExternalTracks,
  setDubMatching,
  SUBTITLE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './player/files';
export { player, type Chapter, type LoopMode, type SdrColor, type Track } from './player/state.svelte';
export {
  notePlaybackRestart,
  positionNow,
  resyncState,
  waitPlaybackSettled,
  waitTimePosChange,
  type ObservedName,
} from './player/mirrors';
export { applyYtdlpPath, ensureYtdlpPath, hasYtdlp, refreshYtdlp, ytdlp } from './player/ytdlp.svelte';
export { initPlayer, beginOpen, watchOpens, loadFiles, pickAndLoadFiles, playerWantedAt, startPlayer, unloadPlayer, type PlayerHooks } from './player/session';
export {
  applyLoopMode,
  ASPECT_AUTO,
  applySpeed,
  setSpeed,
  clearAbLoop,
  cycleAbLoop,
  cycleLoop,
  DELAY_STEP,
  delayIsZero,
  formatDelay,
  LOOP_LABEL,
  nudgeDelay,
  resetAbLoop,
  resetDelay,
  resetPicture,
  roundDelay,
  setPicture,
  setVolume,
  toggleMute,
  togglePause,
  unmute,
  VOLUME_MAX,
  applyAmplify,
  loadAmplify,
  volumeCeiling,
  type PictureProp,
} from './player/commands';
export {
  attachSecondSub,
  attachTrack,
  describeTrack,
  loadTracks,
  matchTrack,
  pickAndAttachTrack,
  pickSecondSub,
  readList,
  removeSubTrack,
  selectSecondSub,
  selectTrack,
  type TrackDesc,
  type TrackWish,
} from './player/tracks';
export {
  applyNormalize,
  applySdrColor,
  isUserConfKey,
  loadNormalize,
  loadSdrColor,
  userConfOptionNames,
} from './player/filters';
export {
  chapterAt,
  chapterTitle,
  jumpChapter,
  loadChapters,
  seekChapter,
  skipKind,
  type SkipKind,
} from './player/chapters';
