/**
 * Booting mpv and handing it files: `initPlayer` (observers, events, the page's hooks),
 * `startPlayer` (options and creation, on the first open) and `loadFiles`, which reads those hooks
 * too.
 */

import { audioDurations } from '$host/files';
import { libmpvLoadError as libmpvLoadErrorHost, mpvLogPath, mpvShaderCacheDir, mpvWid, userMpvConf } from '$host/mpv';
import { subtitleFontsDir as subtitleFontsDirHost } from '$host/subtitle-fonts';
import { open } from '$host/dialogs';
import {
  command,
  createOnOpen,
  getProperty,
  init,
  listenEvents,
  observeProperties,
  setProperty,
  type MpvConfig,
  unload,
} from '$host/mpv';

import { beforeClose } from '../before-close';
import { looksLikeDub } from '../dub-match';
import { latest, type Attempt } from '../latest';
import { noteLoaded, noteSubmitted } from '../announce/played';
import { matchLoad, type Load } from './loads';
import { extensionOf } from '../format';
import { setHdrHint } from '../hdr-output.svelte';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { IS_WINDOWS } from '../platform';
import { loadChapters } from './chapters';
import { applyLoopMode, loadAmplify, loadLoopMode, loopOptions, volumeCeiling } from './commands';
import { AUDIO_EXTENSIONS, isAudioPath, PATH_LIST_SEP, SUB_DIRS, SUBTITLE_EXTENSIONS, VIDEO_EXTENSIONS } from './files';
import { applyNormalize, applySdrColor, forgetSdrColor, isUserConfKey, loadNormalize, loadSdrColor, setUserConfKeys } from './filters';
import { applyProperty, OBSERVED, resyncState, type ObservedName } from './mirrors';
import { player } from './state.svelte';
import { attachTrack, loadTracks } from './tracks';
import { ensureYtdlpPath } from './ytdlp.svelte';
import { isPluginOpening, isPluginSource, optionsFor } from '$lib/plugins/sources';

export type PlayerHooks = {
  /// Runs for every observed property, after its mirror is updated. One callback rather than one
  /// per property: the order inside a single property-change matters (the seekbar rules).
  property?: (name: ObservedName, data: never) => void;
  fileLoaded?: () => void;
  playbackRestart?: () => void;
  /// Before a new file is loaded, with its path. Awaited: load-time mpv options (`start`) must land
  /// before the loadfile command.
  beforeLoad?: (path: string, run: Attempt) => void | Promise<void>;
  /// The videos are about to be handed to mpv, in the same step as the command: the open `run`
  /// (`beginOpen`) is still the newest here, which after the waits that follow it may not be.
  handingOver?: (videos: string[], run: Attempt) => void;
  /// After the videos have been handed to mpv, with the list that was opened: the queue is built
  /// from here, because this module must not know that a playlist module exists.
  filesOpened?: (videos: string[]) => void;
  /// mpv gave up on the file it was opening.
  loadFailed?: () => void;
  /// A `.torrent` file was opened: the torrent client's, never mpv's.
  openTorrentFile?: (path: string) => void;
  /// The viewer dropped subtitle or audio files onto the film playing: a choice of theirs, which a restore
  /// still waiting must not undo.
  viewerAttaches?: (kind: 'sub' | 'audio') => void;
};

let hooks: PlayerHooks = {};

/**
 * Why libmpv-2.dll could not be loaded, or `null` when it loaded (Windows only): mpv's own creation
 * error names neither the file nor the cause.
 */
async function libmpvLoadError(): Promise<string | null> {
  try {
    const failure = await libmpvLoadErrorHost<{ code: number; message: string; missing: string[] } | null>();
    if (!failure) return null;
    const reason = t('error.mpv_load', { reason: failure.message, code: failure.code });
    if (failure.missing.length === 0) return reason;
    return `${reason} ${t('error.mpv_missing', { names: failure.missing.join(', ') })}`;
  } catch {
    return null;
  }
}

/**
 * Subscribes to mpv and arms its creation; returns the teardown callbacks. mpv itself comes up on
 * the first open (`startPlayer`): idle on the start screen it costs a few hundred wakeups a second.
 *
 * `started` runs once mpv is up, before the first file is handed to it; `leaving` as it goes.
 */
export function initPlayer(
  config: PlayerHooks,
  started?: () => Promise<void>,
  leaving?: () => void,
): Array<() => void> {
  hooks = config;
  afterStart = started ?? null;
  beforeUnload = leaving ?? null;
  const unlisteners: Array<() => void> = [];

  // Before the options: the ceiling and the restored volume depend on it.
  player.amplify = loadAmplify();
  player.loopMode = loadLoopMode();
  // A control that shows it before the first file shows the right number.
  player.volume = savedVolume();

  // An open that reaches mpv by another way than `loadFiles` creates it as well.
  createOnOpen(startPlayer);

  unlisteners.push(
    observeProperties(OBSERVED, (ev) => {
      applyProperty(ev);
      // Not in `applyProperty`, which the 1 s sweep shares: this hook is where the page acts on a
      // change (flushing a position, releasing a torrent), and the sweep must not pretend an event
      // happened.
      hooks.property?.(ev.name, ev.data as never);
    }),
  );

  unlisteners.push(
    listenEvents((event) => {
      if (event.event === 'file-loaded') {
        void loadTracks();
        void loadChapters();
        void onLoaded();
        hooks.fileLoaded?.();
      }
      // A URL that fails leaves no other trace: nothing loads and nothing changes.
      if (event.event === 'end-file' && event.reason === 'error') {
        hooks.loadFailed?.();
      }
      if (event.event === 'playback-restart') hooks.playbackRestart?.();
      if (event.event === 'queue-overflow') {
        void resyncState();
        void loadTracks();
        void loadChapters();
      }
    }),
  );

  return unlisteners;
}

/// What `initPlayer` was handed to run once mpv is up.
let afterStart: (() => Promise<void>) | null = null;
/// And what it was handed to run as mpv goes (`unloadPlayer`).
let beforeUnload: (() => void) | null = null;
/// The one creation of mpv: every open waits on the same promise.
let starting: Promise<boolean> | null = null;
/// When something last asked for mpv (`performance.now()`).
let wantedAt = -Infinity;

export function playerWantedAt(): number {
  return wantedAt;
}

/// The saved volume, held under the ceiling the amplification switch sets.
function savedVolume(): number {
  return Math.min(volumeCeiling(), Number(localStorage.getItem('frameplayer.volume') ?? '100'));
}

/**
 * Create mpv, once: every caller gets the same promise, which says whether there is a player.
 * Called as soon as an open is known, so that the rest of the open (a torrent's metadata, the
 * folder's external tracks) runs while mpv starts.
 */
export function startPlayer(): Promise<boolean> {
  wantedAt = performance.now();
  if (!starting) {
    const mine = createPlayer();
    starting = mine;
    // A start that failed is not the session's last word: the next open tries again.
    const failed = () => {
      if (starting === mine) starting = null;
    };
    void mine.then((up) => up || failed(), failed);
  }
  return starting;
}

/**
 * mpv ends while the start screen stands (`mpv-idle.svelte.ts` says when), and the next open
 * creates another, waiting for this one to be gone. The host carries over what this mpv was told
 * (`carry.rs`). `contextOnly` keeps mpv and ends its render context, for measuring.
 */
export function unloadPlayer(contextOnly = false): void {
  if (!player.ready || !unload(contextOnly) || contextOnly) return;
  beforeUnload?.();
  player.ready = false;
  // The next mpv's first report is a change again, not a repeat of this one's.
  player.voConfigured = false;
  forgetSdrColor();
  starting = null;
}

/// Options a line of the viewer's mpv.conf does not win: mpv's own listing beside the player's would
/// name a private file the player's keeps back while it is cast, and answer each press a second time.
const OURS_ALONE = { 'input-media-keys': 'no', 'media-controls': 'no' };

async function createPlayer(): Promise<boolean> {
  const volume = savedVolume();
  // Not awaited: `init` depends on nothing of it, and the hook reads `ytdl_path` when it runs, so a
  // path applied a moment later is in time.
  void ensureYtdlpPath();

  const initialOptions: Record<string, string | number | boolean> = {
    'vo': 'gpu-next',
    'hwdec': 'auto-safe',
    'force-window': 'yes',
    'input-default-bindings': 'no',
    // Under libmpv mpv's own Now Playing entry never learns a title or a pause, and on Windows its
    // `media-controls` would answer a press a second time: the player's own is
    // now-playing.svelte.ts.
    ...OURS_ALONE,
    'osc': 'no',
    'hr-seek': 'yes',
    // Said here rather than left to mpv's default: the host reads it to choose between HDR and SDR
    // output (hdr-output.svelte.ts), and `no` (SDR) is a line of the viewer's mpv.conf.
    'target-colorspace-hint': 'auto',
    // Closed captions (eia_608/708) are built up over many packets, so a seek leaves residue, and a
    // scrub would stack several scenes' captions. The price: a subtitle that began before the seek
    // point stays hidden until the next event.
    'sub-clear-on-seek': 'yes',
    // mpv's default, `exact`, misses `<movie>.rus.srt` and a `Subs/` folder.
    'sub-auto': 'fuzzy',
    // The second subtitle is drawn by sublines.lua on mpv's OSD: the renderer can only pin it to
    // the frame's top edge (second-line.ts). mpv still times it and reports `secondary-sub-text`.
    'secondary-sub-visibility': 'no',
    // Only the floor: `pointAtExternalTracks` widens it per folder before each file opens.
    'sub-file-paths': SUB_DIRS.join(PATH_LIST_SEP),
    // External dubs: mpv's default is `no`, and they are named after the episode with a studio or a
    // language behind it.
    // `pointAtExternalTracks` narrows it for a name too short to match by (`dubMatching`).
    'audio-file-auto': 'fuzzy',
    // Cover art is the web view's to show (audio-screen.svelte.ts). Drawn by mpv it would be the
    // video, and the window would take its shape and size.
    'audio-display': 'no',
    // mpv's own default is 130, too little for quiet films.
    'volume-max': volumeCeiling(),
    // mpv's default, zlib level 7, takes 1.46 s for a 4K frame against 0.73 s here, for the same
    // 16.4 MB. Level 0 (0.21 s, 23.8 MB) is for the throwaway file of a clipboard copy
    // (CLIPBOARD_SHOT_OPTIONS).
    'screenshot-png-compression': 3,
    'volume': volume,
    // Explicit: the manual is ambiguous about the client API's default.
    'ytdl': 'yes',
    // The path is applied when it is known (`applyYtdlpPath`). The hook searches PATH by itself,
    // but a GUI process on macOS has no Homebrew or ~/bin in it.

    // The end of a file is the player's: the end screen, the countdown and a repeating playlist's
    // wrap live there. `yes` stops only on the last entry and advances silently everywhere else.
    'keep-open': 'always',
    ...loopOptions(player.loopMode),
  };

  // mpv's own log, for the issue report (report.svelte.ts): libmpv writes nothing unless asked. A
  // file, not log messages, which would cross into the page one event a line. mpv writes it at
  // `debug` whatever `msg-level` says and truncates it when it opens it.
  const logFile = await mpvLogPath().catch(() => null);
  if (logFile) initialOptions['log-file'] = logFile;

  // The compiled shaders, kept across sessions; libmpv has no place for them by default. Without
  // the cache the picture stands still while they compile: 12 s for ArtCNN under D3D11 (RTX 5080).
  const shaderCache = await mpvShaderCacheDir().catch(() => null);
  if (shaderCache) initialOptions['gpu-shader-cache-dir'] = shaderCache;

  // libplacebo has no specialization constants under D3D11 and writes every constant into the
  // source, so a move between an HDR and an SDR display or a new window size would miss the cache
  // and compile again. As dynamic constants they are uniforms. Not on macOS: Vulkan's
  // specialization constants are not part of the cached source.
  if (IS_WINDOWS) initialOptions['libplacebo-opts'] = 'dynamic_constants=yes';

  // Before init; changing the option later makes mpv refresh its subtitle renderer.
  const subtitleFontsDir = await subtitleFontsDirHost().catch((e) => {
    console.warn('subtitle_fonts_dir failed:', e);
    return null;
  });
  if (subtitleFontsDir) initialOptions['sub-fonts-dir'] = subtitleFontsDir;

  // The window to draw into, given by us: a handle with bit 31 set must not arrive negative, or mpv
  // opens a window of its own. `null` (macOS) leaves it to the host.
  const wid = await mpvWid<number | null>().catch(() => null);
  if (wid != null) initialOptions['wid'] = wid;

  // The viewer's mpv.conf goes on top, the last line wins. A map of its own, because it is the half
  // that may be wrong: see `start`.
  let userOptions: Record<string, string> = {};
  try {
    const conf = await userMpvConf();
    player.mpvConfPath = conf.path;
    userOptions = Object.fromEntries(conf.options);
  } catch (e) {
    console.warn('user_mpv_conf failed:', e);
  }

  /**
   * Start mpv, and do not let the viewer's mpv.conf be the reason there is no player. mpv refuses
   * to initialize over one option it does not know, and options are removed between its versions;
   * the window would then open and the first file hang on "opening…". So on a failure init is
   * retried without the viewer's half, keeping mpv's message, which names the option. Our own
   * defaults stay strict: a failure there is a bug of this file.
   */
  // This mpv's answers, not those of one that was here before it.
  const refusedBefore = player.confError;
  player.confError = null;
  player.initError = null;
  setUserConfKeys(new Set());
  const start = async (): Promise<boolean> => {
    const attempt = async (options: Record<string, string | number | boolean>) => {
      const config: MpvConfig = { initialOptions: options, observedProperties: OBSERVED };
      await init(config);
    };

    if (Object.keys(userOptions).length > 0) {
      try {
        await attempt({ ...initialOptions, ...userOptions, ...OURS_ALONE });
        setUserConfKeys(new Set(Object.keys(userOptions)));
        return true;
      } catch (e) {
        player.confError = String(e);
        console.warn('mpv refused something from mpv.conf; starting without it:', e);
      }
    }

    try {
      await attempt(initialOptions);
      return true;
    } catch (e) {
      player.initError = (await libmpvLoadError()) ?? String(e);
      return false;
    }
  };

  if (!(await start())) return false;
  player.ready = true;
  // Said on screen: the viewer's settings are silently not in force. Once: mpv made again after an
  // unload refuses the same line each time.
  if (player.confError && player.confError !== refusedBefore) showOsd(t('osd.conf_ignored'), { sub: player.confError });
  // A `loop-file` line of the viewer's mpv.conf would make the repeat button lie, so the mode,
  // which is ours to keep, is asserted again.
  applyLoopMode(player.loopMode);
  applyNormalize(loadNormalize());
  applySdrColor(loadSdrColor());
  // What the HDR output choice is now: ours, or the viewer's mpv.conf line when mpv took it.
  void getProperty('target-colorspace-hint', 'string')
    .then(setHdrHint)
    .catch(() => {});

  // mpv sends every property's initial value inside init(), and nothing queues one a listener
  // missed: a mirror left at its JS default would stay wrong until the 1 s resync.
  void resyncState();

  // The scripts the first file is drawn with have to be loaded before it.
  await afterStart?.().catch((e) => console.warn('after mpv start:', e));
  return true;
}

/// The files handed to mpv, each with its open and the external tracks waiting for it: `sub-add`
/// before `file-loaded` fails. A `file-loaded` is matched to its load by path, so an earlier open
/// finishing late does not take a later one's tracks.
let loads: Load<{ kind: 'sub' | 'audio'; path: string }>[] = [];
/// More than this many loads in flight means the oldest will never report.
const LOADS_KEPT = 8;

async function onLoaded() {
  const path = await getProperty('path', 'string').catch(() => null);
  if (path === null) return;
  const [load, rest] = matchLoad(loads, path);
  loads = rest;
  noteLoaded(path, load?.run ?? null);
  for (const item of load?.attach ?? []) await attachTrack(item.kind, item.path);
}

/**
 * **One open plays: the newest.** Every way of opening something to play begins an attempt here,
 * synchronously, before its first await, and checks it after every await. A stale one hands nothing
 * to mpv and lets go of what it acquired that nothing newer adopted. An open made of steps (a
 * torrent's resolve, then its file) passes its attempt on to `loadFiles` rather than beginning a
 * second one.
 */
const playOpens = latest();
/// Audio dropped onto a film, while it waits for the files' lengths (`loadFiles`).
const audioDrops = latest();
export const beginOpen = (): Attempt => playOpens.begin();
/** Whether an open has begun since: for a wait that comes before `loadFiles` and decides whether to call it. */
export const watchOpens = (): Attempt => playOpens.watch();

/**
 * Several files become an mpv playlist: the first plays, the rest queue. Subtitle and audio files
 * are attached to the video instead.
 *
 * - `claim`: the caller's open (`beginOpen`) when this is a step of it. Without one, a call that
 *   will play something begins its own; one that only attaches tracks begins none.
 * - `play`: audio is played whatever plays now, never attached to it.
 * - `takeOver`: the file goes on with the film playing now (another stream of a plugin's film).
 *   Awaited last, once nothing can overtake this open, to say where; the pause stays as it is
 *   unless it answers `true` (it was the end of the file that paused).
 *
 * False when a newer open overtook it before anything reached mpv: a caller with steps after the
 * load stops there.
 */
export async function loadFiles(paths: string[], claim?: Attempt, play = false, takeOver?: () => Promise<boolean>): Promise<boolean> {
  if (paths.length === 0) return true;
  let run = claim;
  // Started now, waited for just before the file is handed over: mpv comes up while the durations
  // and `beforeLoad` run.
  const ready = startPlayer();
  const videos: string[] = [];
  const subs: string[] = [];
  const audios: string[] = [];
  const torrents: string[] = [];
  for (const path of paths) {
    const ext = extensionOf(path);
    // A plugin opened it as a film: it is one, whatever its address ends in.
    if (isPluginSource(path)) videos.push(path);
    else if (SUBTITLE_EXTENSIONS.includes(ext)) subs.push(path);
    else if (AUDIO_EXTENSIONS.includes(ext)) audios.push(path);
    else if (ext === 'torrent') torrents.push(path);
    else videos.push(path);
  }

  // Only when nothing else in the drop is playable: a folder holding a film and its torrent plays
  // the film. One torrent is opened at a time.
  if (torrents.length && !videos.length) {
    // The torrent's own open waits for mpv in `addTorrent`.
    run ??= beginOpen();
    hooks.openTorrentFile?.(torrents[0]);
    return true;
  }

  // Audio with nothing to attach it to is a file to play, and a dub is attached to a picture, never
  // to a song.
  const playingAudio =
    player.hasFile &&
    (isAudioPath(player.filePath) || (player.tracksOf === player.filePath && player.pictureTracks === 0));
  if (!videos.length && (play || !player.hasFile || playingAudio) && audios.length) {
    videos.push(...audios.splice(0));
  }
  // Claimed before any wait. Audio onto a film is claimed only once the durations below say it is
  // no dub.
  if (videos.length) run ??= beginOpen();
  // Onto a film, an audio file is a dub only if it runs as long as the film. One song in the drop
  // makes the whole drop music.
  if (!videos.length && audios.length && player.hasFile) {
    // Not claimed yet, so an open begun while the lengths are read is newer than this drop and
    // wins. Of two such drops the later one decides, whichever lengths come first.
    const since = run ? null : playOpens.watch();
    const drop = audioDrops.begin();
    const lengths = await audioDurations({ paths: audios }).catch(
      () => [] as (number | null)[],
    );
    if (since?.stale || drop.stale) return false;
    const dubs = audios.every((path, i) =>
      looksLikeDub(path, lengths[i] ?? null, player.filePath, player.duration),
    );
    if (!dubs) videos.push(...audios.splice(0));
  }
  if (!videos.length) {
    if (!player.hasFile) {
      showOsd(t('osd.attach_no_file'));
      return true;
    }
    hooks.viewerAttaches?.(subs.length ? 'sub' : 'audio');
    for (const path of subs) await attachTrack('sub', path);
    for (const path of audios) await attachTrack('audio', path);
    return true;
  }

  const mine = (run ??= beginOpen());
  // A player that could not be created fails the open here, before `beforeLoad` takes it over;
  // `player.initError` is on screen.
  if (!(await ready)) throw new Error('mpv is not initialized');
  if (mine.stale) return false;
  // The poster of the film being replaced, from its picture.
  if (player.hasFile) await beforeClose();
  // `beforeLoad` writes down the film being left, so a stale open must not reach it.
  if (mine.stale) return false;
  await hooks.beforeLoad?.(videos[0], mine);
  if (mine.stale) return false;
  // A link may be a web page's, which only yt-dlp opens: its path reaches mpv first.
  if (videos.some((v) => /^https?:\/\//i.test(v))) {
    await ensureYtdlpPath();
    if (mine.stale) return false;
  }
  let plays = true;
  if (takeOver) {
    plays = await takeOver();
    if (mine.stale) return false;
  }
  // A plugin's film goes only with its options, the gate's proxy among them: one whose options were
  // let go of is not fetched by mpv on its own.
  const own = optionsFor(videos[0]);
  if (own === null && isPluginOpening(videos[0])) throw new Error('a plugin’s film is opened only through the player’s gate');
  loads = [
    ...loads,
    {
      path: videos[0],
      run: mine,
      attach: [
        ...subs.map((path) => ({ kind: 'sub' as const, path })),
        ...audios.map((path) => ({ kind: 'audio' as const, path })),
      ],
    },
  ].slice(-LOADS_KEPT);
  noteSubmitted(videos[0], mine);
  hooks.handingOver?.(videos, mine);
  // A plugin's film carries its own options for the one file (plugins/sources.ts). A `referrer` of
  // the viewer's mpv.conf is not for a plugin's server.
  await command('loadfile', own === null ? [videos[0]] : [videos[0], 'replace', '-1', isUserConfKey('referrer') ? `${own},referrer=%0%` : own]);
  for (const p of videos.slice(1)) {
    await command('loadfile', [p, 'append']);
  }
  if (plays) await setProperty('pause', false);
  hooks.filesOpened?.(videos);
  return true;
}

/** File picker for videos. Returns once the selection has been handed to mpv. */
export async function pickAndLoadFiles() {
  // mpv is created while the viewer picks, so the file plays as soon as it is chosen.
  void startPlayer();
  const sel = await open({
    multiple: true,
    filters: [
      // In the first filter: a torrent is another way to arrive at a video.
      { name: t('dialog.video'), extensions: [...VIDEO_EXTENSIONS, 'torrent'] },
      { name: t('dialog.all_files'), extensions: ['*'] },
    ],
  });
  const paths = Array.isArray(sel) ? sel : sel ? [sel] : [];
  if (paths.length) await loadFiles(paths);
}
