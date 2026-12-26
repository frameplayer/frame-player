/**
 * The bridge between mpv's state and the interface: the hooks `initPlayer` is given, and the
 * Windows taskbar's progress bar, which those reports drive. The player module knows nothing about
 * the UI; this is the one place that knows both. Effects are not a substitute for the `property`
 * hook: see the `$effect` rule in docs/rules/frontend.md.
 */

import { demoGivesWay, demoTaken } from './demo.svelte';
import { demoFileLoaded, demoLoadFailed, yieldToFile } from './onboarding.svelte';
import { mainWindow, ProgressBarStatus, windowPictureCovered, windowPictureWash } from '$host/window';
import { getProperty, setProperty } from '$host/mpv';
import { WHITE } from './accent';
import { startBase } from './appearance';
import { audioGround, audioScreen } from './audio-screen.svelte';
import { blackGround } from './black-ground.svelte';
import { appearance } from './appearance.svelte';
import { fsPicture } from '$host/fullscreen';
import { accent } from './accent.svelte';
import { cast, castFollowing, endCast } from './cast.svelte';
import { restoreCrop } from './crop.svelte';
import { curtain, curtainFileLoaded, curtainFileStarted, raiseCurtain } from './curtain.svelte';
import { noteLanding, noteLocalPosition, onReachedEnd, resetEnd, resetSkipGuard } from './endscreen.svelte';
import {
  frameStep,
  frameStepFileChanged,
  frameStepNotePause,
  frameStepNoteRestart,
} from './frame-step.svelte';
import { flushPosition, maybeRecordPosition, rememberTitle } from './history.svelte';
import { dropPluginNotice } from './plugins/notice.svelte';
import { pluginFileLoaded, pluginLoadFailed, pluginPropertyChanged, pluginStreamReturns, queuedRefFailed, replacementFailed } from './plugins/playback.svelte';
import { t } from './i18n.svelte';
import {
  cancelLoadFailure,
  noteOpened,
  openTorrent,
  opening,
  reportLoadFailure,
  resolveTitleIfMissing,
} from './open.svelte';
import { restoreAdjust } from './picture-adjust.svelte';
import { IS_MAC } from './platform';
import { playback } from './playback.svelte';
import {
  isNetworkSource,
  notePlaybackRestart,
  player,
  pointAtExternalTracks,
  resetAbLoop,
  resetPicture,
  type ObservedName,
  type PlayerHooks,
} from './player.svelte';
import { dropPosters, forgetFolder, loadPlaylist, queueFolder } from './playlist.svelte';
import { applyResume, prepareResume, resumeLoadFailed } from './resume.svelte';
import { noteSeekReport, resetSeekProbe, seek } from './seek.svelte';
import { backBufferFor, parseTorrentUrl } from './source';
import { armVideoReady, enterStartScreen, startGround, startScreen } from './start-screen.svelte';
import { fileArrived, fileOpenFailed, fileOpening, quietUi } from './chrome.svelte';
import { cancelStep, schedulePrewarm, step, USE_STEP_ENGINE } from './step-engine.svelte';
import { syncNoteFileLoaded, syncNoteLoadFailed, syncNoteLoadStarting, syncNotePlaybackRestart } from './sync/apply.svelte';
import { noteFileOpened, notePlaying } from './skip-detect.svelte';
import { maybeStartThumbs, thumbsFileLoaded } from './thumbs.svelte';
import { WASH_W, washOver } from './wash';
import { playlistReordered, slideTitle, title } from './title.svelte';
import { noteFilmFailed, noteFilmLeaving, noteFilmOpened, noteFilmUp, noteSeekLanded } from './undo-log';
import { upNextFileLoaded } from './up-next';
import { queueFileLoaded, queueLoadFailed, queueOpening, queuePathMoved } from './queue-mix.svelte';
import { attachTorrentSubtitles, releaseTorrent, torrent } from './torrent.svelte';
import { applyTiming, restoreTrackChoice, viewerAttaches } from './tracks.svelte';
import { restoreUpscale, upscaleSourceChanged } from './upscale.svelte';
import { scheduleShape } from './window-prefs.svelte';
import { resetZoom } from './zoom.svelte';

/// The accent's strength at the middle of the casting screen's glow, as app.css `.cast-ground`
/// writes it (white less, for at a quarter it is a gray fog): the macOS cover draws the same.
export const CAST_GLOW = { color: 0.26, white: 0.12 } as const;

/** The file playing before the last `filename` change; null at the start screen. */
let lastFilename: string | null = null;

/// Throttles the Windows taskbar progress bar to about once a second.
let lastTaskbarUpdate = 0;

/// How long a torrent outlives its file before it is released: longer than the gap between one file
/// and the next, and the start screen's own wait (`enterStartScreen`, which releases it too).
const RELEASE_GRACE_MS = 300;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

/// Release the torrent `hash` unless, by the end of the grace, mpv is playing one of its files
/// again, another torrent has taken its place, or a newer open has claimed it, whose `torrent.info`
/// this would clear. This is the page's own record of the torrent it follows; what the host keeps
/// is `keepTorrents`.
function releaseUnlessReplaced(hash: string) {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    if (torrent.info?.info_hash !== hash) return;
    if (torrent.resolving || opening.pick?.info_hash === hash) return;
    if (opening.busy && parseTorrentUrl(opening.attempting)?.infoHash === hash) return;
    const now = player.filename !== null ? player.filePath : null;
    if (now && parseTorrentUrl(now)?.infoHash === hash) return;
    void releaseTorrent();
  }, RELEASE_GRACE_MS);
}

/// What `initPlayer` is handed: the page's side of every mpv event.
export const playerHooks: PlayerHooks = {
  viewerAttaches,
  beforeLoad: async (path, run) => {
    // First: the lines below let go of the queue and end the cast it reads.
    noteFilmLeaving(run);
    queueOpening();
    demoGivesWay();
    // Its button ("try again") would open over what is being opened now.
    dropPluginNotice();
    // Whatever opens now replaces mpv's playlist: the queued folder's look must not write into the
    // new one.
    forgetFolder(false, run);
    // Two playbacks at once, here and on the television, is never what a viewer meant. The
    // exception is the session moving itself along the queue (`castFollowing`).
    if (cast.active && !castFollowing()) {
      await endCast({ osd: t('cast.stopped'), resumeLocal: false });
      // The television takes its time: a newer open may have begun.
      if (run.stale) return;
    }
    cancelStep();
    fileOpening();
    opening.attempting = path;
    cancelLoadFailure();
    syncNoteLoadStarting();
    opening.busy = isNetworkSource(path);
    // Awaited: mpv's `start` and the external-track folders are read when the file opens, so they
    // have to land before `loadfile`, and the picture on screen has to be dark before the file that
    // replaces it.
    await Promise.all([prepareResume(path, run), raiseCurtain(), pointAtExternalTracks(path)]);
  },
  property: onPlayerProperty,
  fileLoaded: onFileLoaded,
  handingOver: noteFilmOpened,
  // Opening ONE file queues the rest of its folder; several are an explicit selection, left as
  // given.
  filesOpened: (videos) => {
    if (videos.length === 1) void queueFolder(videos[0]);
    else {
      forgetFolder();
      void loadPlaylist();
    }
  },
  loadFailed: () => {
    // A plugin's episode queued by reference, which mpv moved onto by itself: asked of its plugin.
    if (queuedRefFailed()) return;
    // Another stream of a plugin's film: the film goes back to the one it had.
    const returning = pluginStreamReturns();
    if (replacementFailed()) {
      clearTimeout(startScreen.emptyTimer);
      return;
    }
    // And that one did not open either: the start screen, held back until now, has its turn.
    if (returning && player.filename === null && !startScreen.showEmpty) startScreen.emptyTimer = setTimeout(enterStartScreen, 300);
    // Read before `fileOpenFailed`, which ends the attempt. Where the room's film gave way to a
    // file of the viewer's own, the way back to it is run once the failure has been said
    // (`syncNoteLoadFailed`).
    const backToRoom = syncNoteLoadFailed(opening.attempting);
    // A plugin's film that never loaded is over for its plugin too.
    pluginLoadFailed();
    noteFilmFailed();
    resumeLoadFailed();
    fileOpenFailed();
    if (demoLoadFailed()) return;
    reportLoadFailure(backToRoom ?? undefined);
    queueLoadFailed();
  },
  openTorrentFile: (path) => void openTorrent(path),
  playbackRestart: () => {
    armVideoReady();
    noteLanding();
    noteSeekLanded();
    notePlaying();
    // A file of the same shape as the last can change none of the picture's properties, so the
    // window is made to look again and report to the curtain (`settled`).
    if (curtain.on) scheduleShape();
    // Before the waiters are released: a restart nobody stepping asked for is a seek that the frame
    // stepper has to turn forward after.
    frameStepNoteRestart();
    notePlaybackRestart();
    // The one event that means frames are being produced, which is what a room has to be told.
    syncNotePlaybackRestart();
  },
};

/// Reactions to mpv property changes that are not the player module's own business. Runs after the
/// mirror is updated, so `player.x` is already fresh.
function onPlayerProperty(name: ObservedName, data: unknown) {
  // A plugin's film (plugins/playback.svelte.ts). Before the rest, which lets go of the file's
  // position when the file goes.
  pluginPropertyChanged(name, data);
  switch (name) {
    case 'pause':
      if (player.paused && USE_STEP_ENGINE && !step.on) schedulePrewarm();
      frameStepNotePause();
      updateTaskbarProgress();
      if (player.paused) maybeRecordPosition(true);
      break;
    case 'time-pos':
      noteSeekReport();
      // While a gesture owns the position, it sets the knob: mpv still reports the old position or
      // a keyframe's, and the knob would bounce between that and the finger.
      if (!seek.dragging && !step.on && !seek.scrubbing && !seek.settling) seek.value = player.timePos;
      // In this hook rather than an $effect: it must run on a position report, not whenever one of
      // the values it reads changes.
      noteLocalPosition(seek.dragging || seek.scrubbing || seek.settling);
      if (performance.now() - lastTaskbarUpdate > 1000) updateTaskbarProgress();
      break;
    case 'duration':
      maybeStartThumbs();
      break;
    case 'video-params/w':
    case 'video-params/h':
    case 'video-params/gamma':
      upscaleSourceChanged();
      break;
    case 'filename': {
      clearTimeout(startScreen.emptyTimer);
      const hadFile = lastFilename !== null;
      lastFilename = player.filename;
      if (player.filename === null) {
        // mpv's first report, made as it is created by the first open: nothing went away, and that
        // open is still on its way.
        if (!hadFile) break;
        updateTaskbarProgress();
        // The file is gone: commit the last position.
        flushPosition();
        dropPosters();
        // Nothing is playing, so nothing may still be uploading to a swarm. Not at once: `filename`
        // is also null between one file's end and the next one's start, and the next may be this
        // torrent's own, which would open on a stalled stream with `torrent.info` cleared under it.
        if (torrent.info) releaseUnlessReplaced(torrent.info.info_hash);
        // Not when the start screen is already up (`backToStart` raises it before the stop): a
        // second run would reshuffle its cards under the cursor. Nor while a plugin's film changes
        // its stream. The mini player is left there and not here: between two files of a queue it
        // stays.
        if (!startScreen.showEmpty && !pluginStreamReturns()) startScreen.emptyTimer = setTimeout(enterStartScreen, 300);
      } else {
        startScreen.showEmpty = false;
        if (!hadFile) quietUi();
        fileArrived();
        setTimeout(() => slideTitle(), 120);
      }
      break;
    }
    case 'eof-reached':
      // Decoding backward, the start of the file is mpv's end: the frame stepper reached the first
      // frame.
      if (frameStep.reverse) break;
      if (player.eofReached) onReachedEnd();
      else resetEnd();
      break;
    case 'playlist-count':
      void loadPlaylist();
      break;
    case 'media-title':
      // Free: mpv passed on what yt-dlp resolved, and it keeps the recent-links list readable. Only
      // a title of its own: without one mpv answers the file name here, and `resolveTitle` would
      // return it as the site's.
      if (player.ownTitle && player.filePath) rememberTitle(player.filePath, player.ownTitle);
      break;
    case 'path':
      // The net under `raiseCurtain`, for a file that reached mpv by a way that is not one of our
      // verbs. A real file over onboarding's demo wins.
      void yieldToFile(player.filePath);
      if (player.filePath) curtainFileStarted();
      frameStepFileChanged();
      void setProperty('demuxer-max-back-bytes', backBufferFor(player.filePath)).catch(() => {});
      resetSeekProbe();
      resetSkipGuard();
      maybeStartThumbs();
      queuePathMoved();
      break;
    case 'playlist-pos':
      if (player.playlistPos !== title.lastPlaylistPos) {
        title.slideDir = player.playlistPos > title.lastPlaylistPos ? 'next' : 'prev';
        // Consumed by the next slideTitle: mpv reports the new position before the new filename.
        title.playlistStepped = true;
        title.lastPlaylistPos = player.playlistPos;
        void checkReorder(player.playlistPos, player.filePath);
      }
      break;
  }
}

/// A position change is a step only if another file comes with it. Asked of mpv rather than the
/// queue mirror, which reloads after the move; `path` is the one playing when the position moved.
async function checkReorder(pos: number, path: string | null) {
  if (!path || pos < 0) return;
  const at = await getProperty(`playlist/${pos}/filename`, 'string').catch(() => null);
  if (at === path && player.filePath === path && title.lastPlaylistPos === pos) playlistReordered();
}

function onFileLoaded() {
  player.fileLoads++;
  noteFileOpened();
  pluginFileLoaded();
  thumbsFileLoaded();
  upNextFileLoaded();
  // The demo's own load may land while a file of the viewer's is being opened. It is not that
  // file's arrival: the attempt stands, and so does the position mpv was told to start it at.
  const unsure = demoTaken();
  void demoFileLoaded().then((demos) => {
    if (!unsure || demos) return;
    noteFilmUp();
    noteOpened();
    applyResume();
  });
  curtainFileLoaded();
  if (!unsure) {
    noteFilmUp();
    noteOpened();
  }
  resetZoom(true);
  // Rotation, aspect, loop points, track delays and the subtitle frame-rate stretch are global in
  // mpv and would outlive the file.
  resetPicture();
  restoreCrop();
  restoreAdjust();
  restoreUpscale();
  resetAbLoop();
  applyTiming();
  // Subtitles the torrent itself carries: `sub-auto` finds no local file to look beside.
  void attachTorrentSubtitles();
  restoreTrackChoice();
  resetEnd();
  void loadPlaylist();
  queueFileLoaded();
  resolveTitleIfMissing();
  // Releases the knob, clears mpv's sticky `start`, and seeks only if the load did not already
  // begin at the resume point.
  if (!unsure) applyResume();
  // Last: it reads the title and the duration, which the rest may still change.
  void syncNoteFileLoaded();
}

function updateTaskbarProgress() {
  // On macOS this would be a bar over the Dock icon.
  if (IS_MAC) return;
  lastTaskbarUpdate = performance.now();
  const win = mainWindow;
  // `playback`, not `player`: while casting mpv sits paused on the file it handed over, and the
  // position lives on the television.
  const time = playback.position;
  const total = playback.duration;
  const paused = playback.paused;
  if (!player.hasFile || total <= 0) {
    void win.setProgressBar({ status: ProgressBarStatus.None }).catch(() => {});
    return;
  }
  void win
    .setProgressBar({
      status: paused ? ProgressBarStatus.Paused : ProgressBarStatus.Normal,
      progress: Math.min(100, Math.max(0, Math.round((time / total) * 100))),
    })
    .catch(() => {});
}

/// The seekbar follows the TV while casting. Safe as an $effect because on a drag release
/// `cast.time` is already the optimistic release position. `remote`, not `active`: while the
/// prepare rung runs local playback continues, and time-pos owns the knob.
export function initCastFollow() {
  $effect(() => {
    const time = cast.time;
    if (!cast.remote) return;
    if (!seek.dragging) seek.value = time;
    // The taskbar has no other driver while casting: with the local player parked `time-pos` never
    // arrives. Inside the `remote` guard, for on the local branch the update reads mpv's mirrors,
    // and this effect would re-run ten times a second through ordinary playback.
    updateTaskbarProgress();
  });
  // What the host shows where the page is not drawn (a fullscreen transition): never the local
  // player's last frame. While casting it is the casting screen's ground with the accent in force,
  // under the start screen its plain color (mpv still holds the last film's frame there), for a
  // song its cover's blur, or that blur's mean color on Windows. Windows also learns that there is
  // no picture (`fsPicture`), and ignores the casting screen's call: the page's own ground is
  // enough there.
  $effect(() => {
    const colors = accent.colors;
    const song = !cast.remote && audioGround();
    const ground = song || (!cast.remote && startGround());
    fsPicture.none = ground;
    // Without the panel bar there is no `data-theme`: the root's base, the glass theme's.
    const theme = appearance.host.panel ? appearance.look.theme : 'glass';
    const wash = washOver(startBase(theme, blackGround.on), song ? audioScreen.wash : null);
    void windowPictureWash({ width: WASH_W, pixels: wash.pixels }).catch(() => {});
    void windowPictureCovered({
      on: cast.remote || ground,
      glow: colors.fill,
      strength: colors === WHITE ? CAST_GLOW.white : CAST_GLOW.color,
      ground: ground ? wash.mean : '',
    }).catch(() => {});
  });
}

