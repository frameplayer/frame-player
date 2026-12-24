declare module 'native:mpv' {
  export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
  export function init(options: [string, Value][], observed: [string, string][]): void;
  export function command(name: string, args: Value[]): void;
  export function setProperty(name: string, value: Value): void;
  export function getProperty(name: string, format: string): Value;
  export function destroy(): void;
  /** mpv, or its render context alone, ended on a thread; the `event` `unloaded` is its end. Whether there was one. */
  export function unload(contextOnly: boolean): boolean;
  export function takePendingFiles(): string[];
  export function takeFullscreenRequest(): boolean;
  export function openDialog(multiple: boolean, directory: boolean): Promise<string[]>;
  /** The player's small commands (src/commands.rs), under version 1's names in camelCase. */
  export function folderEntries(path: string): Promise<string[]>;
  export function releaseHash(path: string): Promise<{ hash: string; size: number }>;
  export function pathsExist(paths: string[]): Promise<boolean[]>;
  export function externalTrackDirs(path: string): Promise<{ subs: string[]; audio: string[] }>;
  export function userMpvConf(): { path: string; options: [string, string][] };
  export function mpvConfSet(key: string, value: string | null): void;
  export function thirdPartyNotices(): string;
  export function screenshotDir(): string;
  export function screenshotClipPath(): string;
  export function screenshotToClipboard(path: string): Promise<void>;
  export function trashFile(path: string): Promise<void>;
  export function primaryButtonDown(): boolean;
  /** macOS, FPUI_PTR_TEST=1: a pointer event fed in process (0 move, 1 press, 2 release, 3 drag, 4 leave); the cursor the window takes goes to stderr. */
  export function testPointer(kind: number, x: number, y: number, tag: string): void;
  export function doubleClickTime(): number;
  /** backdrop.rs: how much of the picture's bottom the glass is given, CSS px, for a floating bar dragged up the window; 0 its own strip. Absent from older hosts. */
  export const glassStrip: undefined | ((css: number) => void);
  /** macOS (corners.m): the radius of the window's corners, points; 0 for square ones. Absent on Windows, whose corners are the system's. */
  export const windowCorners: undefined | ((radius: number) => void);
  /** The system's accent color, `#rrggbb`; null when the system does not say. From the first call on, `accent` reports its changes. */
  export function systemAccent(): string | null;
  /**
   * Whether the display the window is on can show HDR (Windows: HDR the display supports; macOS: EDR headroom the
   * screen can have) and whether it is on now (Windows HDR switched on; headroom above SDR now). Windows answers
   * from a task, macOS at once.
   */
  /** Null when the system does not say. */
  export function hdrStatus(): { supported: boolean; enabled: boolean } | null | Promise<{ supported: boolean; enabled: boolean } | null>;
  /**
   * What the driver of the adapter the picture is drawn on accepts: RTX Video Super Resolution, RTX Video HDR, Intel
   * Video Super Resolution (ROADMAP-v2 V2-28). Asked once. `apple`: VideoToolbox's super resolution, macOS only.
   */
  export function systemUpscalers(): { rtx: boolean; rtxHdr: boolean; intel: boolean; apple?: boolean; appleMax?: { w: number; h: number } | null } | null | Promise<{ rtx: boolean; rtxHdr: boolean; intel: boolean; apple?: boolean; appleMax?: { w: number; h: number } | null } | null>;
  /**
   * Whether the driver applies each now, from a test frame (Windows; absent elsewhere). Null: could not tell.
   * `rtxHdrPeak`: RTX Video HDR's peak in nits as the NVIDIA app has it set; null where none is written.
   */
  export const systemUpscalersActive: undefined | (() => { rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak?: number | null } | null | Promise<{ rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak?: number | null } | null>);
  export function debugLogState(): { verbose: boolean; since: number | null; from_env: boolean };
  export function debugLogSet(on: boolean): { verbose: boolean; since: number | null; from_env: boolean };
  /** logs.rs: mpv's `log-file` for this session (cache folder `logs/mpv.log`; last session's kept as `mpv.prev.log`). */
  export function mpvLogPath(): Promise<string>;
  /** logs.rs: the tail of the log file mpv was started with (ours, or a `log-file` of the viewer's mpv.conf), recorded by the host at mpv's start; null without one. */
  export function diagMpvTail(): Promise<{ source: 'player' | 'mpv.conf'; tail: string; total: number; shown: number } | null>;
  /** logs.rs: the tail of the host's own log (`frameplayer.log`), or no lines and why. */
  export function diagNativeTail(): Promise<{ lines: string[]; dropped: number; capture: string }>;
  /** logs.rs: the file "Open log folder" shows in its folder; null when there is none yet. */
  export function diagLogFile(): Promise<string | null>;
  /** logs.rs: whether this copy is installed (and portable), and the FFmpeg the previews decode with. */
  export function diagBuild(): { installed: boolean; portable?: boolean; ffmpeg: string };
  export function zoomPan(z: number, x: number, y: number): void;
  export function mpvShaderCacheDir(): string;
  /** Now Playing (now_playing.rs): handlers once, then the listing; commands arrive on `remote`. */
  export function nowPlayingStart(): void;
  export function nowPlayingSet(info: unknown): void;
  export function subtitleFontsDir(): string;
  export function subtitleFontsList(): Promise<unknown[]>;
  export function subtitleFontAdd(path: string): Promise<unknown>;
  export function subtitleFontRemove(name: string): void;
  export function hidden(): boolean;
  export function resourceDir(): string;
  /** The host's data directory: settings files, caches, screenshots. */
  export function dataDir(): string;
  /** Whether mpv draws into a native layer under the page (the page then asks for a transparent backdrop). */
  export function layerRoute(): boolean;
  /** FPUI_GLASS: `slang` when unset, `css`; `off` for none. */
  export function glass(): string;
  export function glassCycle(): string;
  export function glassDrive(): string;
  export function glassEnv(name: string): string;
  export function glassMs(): number;
  /** `FPUI_GLASS_LOG=1` or `FPUI_OSC_LOG=1`: log the control bar's hide and show (osc-log.svelte.ts). */
  export function oscLog(): boolean;
  /** A diagnostic line on the host's stderr, stamped with the host's clock. */
  export function oscLogLine(line: string): void;
  /** Windows: Skathi logs each draw of the page for the next `ms` (`[sk-present]`); macOS: nothing. */
  export function oscLogPresents(ms: number): void;
  /** Windows, FPUI_FS_ANIM (on by default since 2.0.0-beta.7; `0` turns it off): the fullscreen animation's length in ms, 0 when off (macOS has none). */
  export function fsAnimMs(): number;
  /** macOS only: the fullscreen state the page wants; the host applies it now or after the transition under way. */
  export function fsWant(on: boolean): void;
  export function fsAnimEnter(ms: number): boolean;
  export function fsAnimExit(ms: number): boolean;
  /** thumb_service.rs (src/thumbs.rs). The bytes are [f64 key LE][JPEG], as the player's raw Response. */
  export function thumbStart(path: string, duration: number): Promise<void>;
  export function thumbStop(): void;
  /** The storyboard of a link so far, `[step, more, cell, cell, ...]`, from what playback has loaded (src/stream_cells.rs); empty when unknown. */
  export function streamCells(path: string, duration: number, opening: number): number[];
  export function streamCellsEnd(opening: number): void;
  export function thumbGet(path: string, pos: number, exact: boolean): Promise<Uint8Array>;
  export function setPrivatePaths(paths: string[], all: boolean, allowed: string[], links: boolean, torrentRoot: string): void;
  export function forgetThumbs(path: string): Promise<void>;
  export function forgetThumbsUnder(folder: string): Promise<number>;
  export function forgetPrivateThumbs(): Promise<number>;
  export function clearThumbCache(): Promise<void>;
  export function posterFrame(path: string, pos: number, id: string, epoch: number): Promise<Uint8Array>;
  export function posterFrameWide(path: string, pos: number, width: number, id: string, epoch: number): Promise<Uint8Array>;
  /** The disk caches' purge count, read synchronously: what a poster write is held to (thumbs.rs `cache_epoch`). */
  export function cacheEpoch(): number;
  export function posterSaved(id: string, width: number): Promise<Uint8Array>;
  export function posterFramePath(hdr: boolean): string;
  export function posterFromFrame(id: string, source: string): Promise<boolean>;
  export function posterFrameReady(): Promise<boolean>;
  export function sweepPosterFrames(): Promise<void>;
  export function discardPosterFrame(): void;
  export function forgetPoster(id: string): void;
  export function purgeLinkPosters(): Promise<number>;
  export function prunePosters(keep: string[]): Promise<number>;
  export function cropDetect(path: string, positions: number[] | null): Promise<{ x: number; y: number; w: number; h: number } | null>;
  export function containerTitles(paths: string[]): Promise<(string | null)[]>;
  /** picture_shape.rs: `[w, h]` of a local file's picture from its header, as mpv will show it; null for anything else. */
  export function pictureShape(path: string): Promise<[number, number] | null>;
  /** audio_meta.rs: an audio file's cover, empty when it has none; `[disc, track]` and seconds per file, `null` where unknown. */
  export function coverArt(path: string): Promise<Uint8Array>;
  export function audioTrackNumbers(paths: string[]): Promise<([number, number] | null)[]>;
  export function audioDurations(paths: string[]): Promise<(number | null)[]>;
  /** A series' opening, by its sound shared with `neighbor` (another episode); both whole files on disk. */
  /** An episode's closing credits, by their song shared with a neighbor and by a run of black at its end with its subtitles' timing; whole files on disk. */
  export function creditsFind(path: string, subtitles: string[], neighbors: string[]): Promise<{ start: number; end: number } | null>;
  export function introFind(path: string, neighbor: string): Promise<{ start: number; end: number } | null>;
  /** The keyframe groups around `pos`, in seconds of the file, and physical memory in bytes (0: unknown). A whole file only. */
  export function frameStepProbe(path: string, pos: number): Promise<{ start: number; next: number | null; prev: number | null; longest: number; ram: number }>;
  export function on(event: 'event', handler: (event: { event: string } & Record<string, Value>) => void): () => void;
  /** A Now Playing command (pause, play, toggle, next, previous, seek with `position`). */
  export function on(event: 'remote', handler: (command: { command: string; position?: number }) => void): () => void;
  /** Windows: subtitles or the OSD reach above the overlay band, so the overlay takes the whole video. */
  export function on(event: 'overlay', handler: (payload: { full?: boolean }) => void): () => void;
  /** macOS: the green button or AppKit's menu asked for fullscreen in or out. */
  export function on(event: 'fullscreen', handler: (payload: unknown) => void): () => void;
  /** macOS: an item of the app's menu the host added (`settings`). */
  export function on(event: 'menu', handler: (payload: { id?: string }) => void): () => void;
  /** macOS: a quit that asks no window to close waits for `quitReady` (quit.rs). */
  export function on(event: 'quit', handler: (payload: unknown) => void): () => void;
  /** macOS, fullscreen without a Space: the title bar came to the top edge (`on`) or went. */
  export function on(event: 'topbar', handler: (payload: { on?: boolean }) => void): () => void;
  /** macOS: a live resize by the pointer began (`on`) or ended. */
  export function on(event: 'resizing', handler: (payload: { on?: boolean }) => void): () => void;
  /** macOS (scroll_phase.rs): a scroll's fingers on the trackpad (`down`) or lifted. */
  export function on(event: 'scroll-phase', handler: (payload: { down?: boolean }) => void): () => void;
  /** macOS: files arrived from the system while running; `takePendingFiles` has them. */
  export function on(event: 'open', handler: (payload: unknown) => void): () => void;
  /** A window this player opened asks it for another; `takeWindowRequests` has the request. */
  export function on(event: 'window', handler: (payload: unknown) => void): () => void;
  /** macOS: a link to the player (`frameplayer2://`) arrived while running; `takePendingLinks` has it. */
  export function on(event: 'link', handler: (payload: unknown) => void): () => void;
  /** The system's accent color changed. */
  export function on(event: 'accent', handler: (payload: { color?: string }) => void): () => void;
  /** audio_output.rs: the system's default output changed, to this device (null: none it can name). From the first `audioOutputDefault` on. */
  export function on(event: 'audio-output', handler: (device: { id: string; name: string } | null) => void): () => void;
  /** macOS, FPUI_OVL_BAND=auto: the fraction of the height the overlay band should take. */
  export function on(event: 'band', handler: (band: { f?: number }) => void): () => void;
  /** A render call has run past 300 ms (`since`, ms since the epoch), or it has returned (`done`). */
  /** The answer to `previewFrame` number `id`: the frame's time, or why there is none. */
  export function on(event: 'preview', handler: (answer: { id: number; ok: boolean; value?: number; error?: string }) => void): () => void;
  /** The answer to `scrubOpen` number `id`. */
  export function on(event: 'scrub', handler: (answer: { id: number; ok: boolean }) => void): () => void;
  export function on(event: 'render-busy', handler: (payload: { since?: number; done?: boolean }) => void): () => void;
}

/**
 * Casting (src/cast_module.rs): Google Cast and DLNA. A function whose first argument is `job`
 * starts work and returns at once; its answer is the `done` event with that number.
 */
declare module 'native:cast' {
  interface Status {
    state: string;
    error: string | null;
    time: number;
    duration: number;
    volume: number;
    muted: boolean;
    volume_known: boolean;
    volume_fixed: boolean;
    fetches: number;
    device: string | null;
  }
  interface Track {
    file: string | null;
    index: number;
    lang: string | null;
    title: string | null;
    transcode?: boolean;
    channels?: number;
  }
  export function castDiscoverStart(hints: string[]): void;
  export function castDiscoverStop(): void;
  export function castDevices(): unknown[];
  export function dlnaDiscoverStart(hints: string[]): void;
  export function dlnaDiscoverStop(): void;
  export function dlnaDevices(): unknown[];
  /** The televisions' names an issue report must not carry. */
  export function castSecrets(): { kind: 'device'; value: string }[];

  export function castConnect(device: { id: string; name: string; model: string; ip: string; port: number; video?: boolean | null }): void;
  export function castLoad(job: number, path: string, position: number, title: string | null, hidden: boolean, hls: string | null): void;
  export function castLoadUrl(url: string, name: string, position: number, title: string | null): void;
  /** A torrent still downloading served to the television; answers its URL. */
  export function castServeTorrent(job: number, infoHash: string, index: number, name: string, deviceIp: string, hidden: boolean): void;
  export function castControl(action: string, value: number | null): void;
  export function castStatus(): Status;
  /** Ends the session and the LAN server: where the television was. */
  export function castDisconnect(): number;

  export function dlnaConnect(device: { id: string; name: string; model: string; ip: string; location: string; control_url: string; rendering_url: string | null; mimes: string[] }): void;
  /** Answers the MIME type the file was sent as. */
  export function dlnaLoad(job: number, path: string, position: number, title: string | null, hidden: boolean, subtitle: string | null): void;
  export function dlnaLoadUrl(
    job: number,
    args: { url: string; mime: string; size: number | null; duration: number; position: number; title: string | null; subtitle: string | null },
  ): void;
  export function dlnaControl(job: number, action: string, value: number | null): void;
  export function dlnaStatus(): Status;
  /** Answers the position. */
  export function dlnaDisconnect(job: number): void;

  /** Answers the lines of the check: `{id, state, detail}[]`. */
  export function castDiagnose(job: number, ip: string, castPort: number | null, dlnaLocation: string | null): void;

  export function castPrepareCached(
    path: string,
    audioIndex: number,
    transcodeAudio: boolean,
    sound: { ext: string; codec: string; channels: number } | null,
  ): Promise<string | null>;
  /** Answers the prepared copy's path. */
  export function castPrepare(
    job: number,
    args: {
      path: string;
      audio_index: number;
      transcode_audio: boolean;
      channels: number;
      hevc_tag: boolean;
      duration: number;
      cap_bytes: number;
      sound: { ext: string; codec: string; channels: number } | null;
    },
  ): void;
  /** Answers the copy's path, or null for a probe that found none. */
  export function castPrepareTracks(
    job: number,
    args: { path: string; audio: Track[]; subs: Track[]; hevc_tag: boolean; duration: number; cap_bytes: number; probe: boolean },
  ): void;
  /** Answers the copy's path, or null when the file has no track in `codecs`. */
  export function castDlnaSoundCopy(job: number, args: { path: string; codecs: string[]; duration: number; cap_bytes: number }): void;
  /** Answers the playlist's path. */
  export function castHlsPrepare(
    job: number,
    args: { path: string; audio_index: number; transcode_audio: boolean; channels: number; fmp4: boolean; duration: number },
  ): void;
  /** Answers the hardware H.264 encoder's name, or null. */
  export function castConvertEncoder(job: number): void;
  /** `target`: `hls` (Cast) or `ts` (DLNA). Answers the conversion once a television can be given it. */
  export function castConvertStart(job: number, args: { path: string; target: 'hls' | 'ts'; position: number; audio_index: number }): void;
  export function castConvertStatus(): { info: unknown; speed: number; running: boolean } | null;
  export function castConvertStop(): Promise<void>;
  export function castLoadConverted(job: number, position: number, title: string | null, hidden: boolean): void;
  /** Answers the MIME type the stream was sent as. */
  export function dlnaLoadConverted(job: number, title: string | null, hidden: boolean): void;
  export function castPrepareCancel(): Promise<void>;
  export function castForgetPrepared(path: string): Promise<void>;
  export function castCacheSize(): Promise<number>;
  export function castClearCache(): Promise<number>;

  // AirPlay (macOS; on Windows each answers as version 1's command does there).
  export function airplayDetect(job: number, on: boolean): void;
  /** Answers a boolean. */
  export function airplayRoutes(job: number): void;
  export function airplayOpen(job: number, path: string, position: number, hidden: boolean, anchor: { x: number; y: number; w: number; h: number } | null): void;
  export function airplayReplace(job: number, path: string, position: number, hidden: boolean, fresh: boolean): void;
  /** Answers `Status` with `peer` and `model`. */
  export function airplayStatus(job: number): void;
  export function airplayControl(job: number, action: string, value: number | null): void;
  export function airplaySelect(job: number, audio: number, sub: number): void;
  /** Answers the position. */
  export function airplayDisconnect(job: number): void;
  /** `plan`: `HlsPlan` of airplay_hls.rs, in the page's spelling. Answers the session directory. */
  export function airplayHlsPrepare(
    job: number,
    path: string,
    plan: { audio: Track[]; subs: Track[]; hevcTag: boolean; width: number; height: number; frameRate: number; range: string | null; hidden: boolean },
    duration: number,
  ): void;
  /** The picker placed at the anchor without a player or a press: what it is there. */
  export function airplayProbe(job: number, anchor: { x: number; y: number; w: number; h: number }): void;

  /** The answer of a call that took a `job` number. */
  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
  /** How far the running prepare has got, 0..1. */
  export function on(event: 'prepare', handler: (fraction: number) => void): () => void;
}

declare module 'native:torrents' {
  /** Every call takes a `job` number and returns at once; its answer is the `done` event (torrent_module.rs). */
  type Job = number;
  /** `prefs`: `SessionPrefs` (torrent/session.rs). Answers `TorrentInfo`. */
  export function torrentAdd(job: Job, source: string, prefs: unknown): void;
  /** Gives up on the `torrentAdd` started with `job`, which then answers `resolve_canceled`. Answers nothing itself. */
  export function torrentAddCancel(job: Job): void;
  export function torrentStatus(job: Job, infoHash: string, index: number): void;
  /** Answers `[start, end][]`, fractions of the file that are on disk. */
  export function torrentBuffered(job: Job, infoHash: string, index: number): void;
  export function torrentLocalPath(job: Job, infoHash: string, index: number): void;
  export function torrentFolder(job: Job, infoHash: string): void;
  export function torrentOfflineFile(job: Job, infoHash: string, index: number): void;
  export function torrentPrefetch(job: Job, infoHash: string, index: number): void;
  /**
   * The opening (`kind` "intro") or credits ("credits") of a file still downloading, in its windows only
   * (torrent/windows.rs). `file` and `others` are `{infoHash, index}`. Answers a span or null.
   */
  export function torrentSkipFind(job: Job, kind: string, file: unknown, others: unknown, duration: number, ahead: boolean): void;
  /** Answers `Tracks` (torrent/tracks.rs) for the file at `url`, one of the player's own stream URLs. */
  export function torrentProbe(job: Job, url: string): void;
  export function torrentRelease(job: Job, infoHash: string): void;
  export function torrentKeep(infoHashes: string[], playing: string, file: number): void;
  export function torrentRelocate(job: Job, oldHash: string, newHash: string): void;
  export function torrentList(job: Job): void;
  export function torrentForget(job: Job, path: string): void;
  export function torrentForgetFiles(job: Job, path: string, names: string[]): void;
  export function torrentClearCache(job: Job): void;
  /** Answers `[path, isDefault]`. */
  export function torrentDir(job: Job): void;
  export function torrentSetDir(job: Job, path: string | null): void;
  /** Each answers whether a live session had to be torn down. */
  export function torrentSetSeeding(job: Job, seeding: boolean): void;
  export function torrentSetPortForward(job: Job, on: boolean): void;
  export function torrentSetProxy(job: Job, url: string): void;
  export function torrentSetEncryption(job: Job, mode: string): void;
  export function torrentSetRoute(job: Job, route: unknown): void;
  export function torrentPortStatus(job: Job, on: boolean): void;
  export function netInterfaces(job: Job): void;
  export function feedRead(job: Job, url: string, proxy: string): void;
  export function feedTorrent(job: Job, url: string, proxy: string): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}

declare module 'native:catalog' {
  /** Every call takes a `job` number and returns at once; its answer is the `done` event (catalog_module.rs). */
  type Job = number;
  type ReleaseQuery = { base: string; key: string; title: string; originalTitle: string | null; year: number | null; season: number | null };
  /** Answers `{indexer, disabled, notice}`, empty on any failure. */
  export function catalogConfig(job: Job, url: string): void;
  /** Answers whether the metadata proxy's `/health` answered. */
  export function catalogReady(job: Job, proxy: string): void;
  export function catalogTrending(job: Job, proxy: string, locale: string): void;
  export function catalogSearch(job: Job, proxy: string, query: string, locale: string): void;
  /** `kind`: `movie` or `tv`; `id`: TMDB's. */
  export function catalogDetails(job: Job, proxy: string, kind: string, id: number, locale: string): void;
  /** A report or a request, as JSON, to the player's own intake (feedback.rs); answers `{id}`. */
  export function feedbackSend(job: Job, body: string): void;
  export function catalogReleases(job: Job, query: ReleaseQuery): void;
  /** Answers a newer release of the one on disk, or null. */
  export function catalogFindUpdate(job: Job, query: ReleaseQuery, known: { url: string | null; hash: string; name: string | null; quality: number | null }): void;
  /** Answers `{magnet, info_hash, name}`: the redirect's magnet, or the `.torrent`'s hash and name (cached). */
  export function catalogTorrent(job: Job, url: string): void;
  /** covers.rs: the cover lookup's gate, the switch combined with the catalog's; sets a flag, answers nothing. */
  export function coverAllow(on: boolean): void;
  /** covers.rs: `/search/movie|tv` for a query parsed from `source`; `done` with catalog items, or `cover_off` / `cover_source` / `cover_private`. */
  export function coverSearch(job: Job, args: { proxy: string; source: string; kind: string; query: string; locale: string }): void;
  /** covers.rs: a title's details (runtime, a season's episodes); gated as `coverSearch`. */
  export function coverDetails(job: Job, args: { proxy: string; source: string; kind: string; id: number; season: number | null; locale: string }): void;
  /** covers.rs: the TMDB id a `.nfo` beside a local file names: `{kind, id}` or null. */
  export function coverNfo(job: Job, path: string): void;
  /** skip_times.rs: the open databases of openings and credits checked when due; `done` with whether a copy changed. */
  export function skipTimesRefresh(job: Job): void;
  /** skip_times.rs: what they mark for an episode or a film, from the copies here: `{intro, recap, credits}`. */
  export function skipTimesFind(job: Job, asked: { kind: string; mal?: number; anilist?: number; anidb?: number; tmdb?: number; imdb?: string | null; season: number | null; episode: number | null; duration: number }): void;
  /** oembed.rs: a web video's title from its site's oEmbed endpoint; `done` with a string or null. */
  export function oembedTitle(job: Job, url: string): void;
  /** The announcement feed's verified copy on disk, no request: `{serial, base, entries, devOrigin, refused}` (announce.rs). */
  export function announceCached(job: Job, version: string): void;
  /** The announcement feed read from the host, verified and kept: the same answer. */
  export function announceFetch(job: Job, version: string): void;
  /** The daily activity report, if today has none yet (activity.rs): the last report as it was sent, or null. */
  export function activitySeen(job: Job, version: string): void;
  /** Whether the daily report may be made (activity.rs), at the start and at every change; sets a flag, answers nothing. */
  export function activityAllow(on: boolean, fresh: boolean): void;
  /** The last activity report as it was sent, or null. No request. */
  export function activityLast(job: Job): void;
  /** Whether crash reports are written and sent (crash.rs, which keeps the switch), and the switch: answers what it is now. */
  export function crashEnabled(): boolean;
  export function crashEnable(on: boolean): boolean;
  /** An announcement's image, poster or subtitle file, allowed hosts only, checked against `sha256`: base64 of the bytes. */
  export function announceMedia(job: Job, url: string, sha256: string): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}

declare module 'native:subtitles' {
  /** Every call but `subsDeleteFile` takes a `job` number and returns at once; its answer is the `done` event (subtitles_module.rs). */
  type Job = number;
  /** The account as known here: `{signed_in, username, remembered_password, allowed_downloads, remaining_downloads, level, keychain_failed}`; with `refresh`, the live allowance. */
  export function subsAccount(job: Job, refresh: boolean): void;
  /** Answers the account, as `subsAccount` does. */
  export function subsLogin(job: Job, username: string, password: string, rememberPassword: boolean): void;
  /** Answers the signed-out account. */
  export function subsLogout(job: Job): void;
  /** Answers `{items, match_kind, hash_tried, hash_blocked, total}`. */
  export function subsSearch(
    job: Job,
    query: { path: string | null; query: string | null; languages: string; season: number | null; episode: number | null },
  ): void;
  /** Answers `{path, remaining, reset, sha256}`: where the file landed, the day's allowance, and the file's SHA-256. */
  export function subsDownload(job: Job, fileId: number, videoPath: string | null, language: string): void;
  /** Deletes a subtitle file this player downloaded if its content is still `sha256`; refuses any other kind of file, and one that changed with `changed`. */
  export function subsDeleteFile(path: string, sha256: string): Promise<void>;

  /** A failure: the API's words in `error`, `kind` `quota` for a spent daily allowance (else `other`), `reset` when it renews. */
  export function on(
    event: 'done',
    handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string; kind?: string; reset?: string | null }) => void,
  ): () => void;
}

/** The page's module for plugins (src/plugins_module.rs). An isolate is refused by it, whatever it was granted. */
declare module 'native:plugins' {
  interface Section {
    id: string;
    title: string;
    search: boolean;
  }
  type Permission = 'net' | 'storage' | 'storage.synced' | 'secrets' | 'player.open' | 'playback' | 'catalog.open' | 'toast' | 'image' | 'browser';
  type Level = 'vm' | 'process';
  /** The package's own words, for one language. */
  interface Labels {
    name: string | null;
    description: string | null;
    sections: Record<string, string>;
    /** By the key a permission's `reason` names. */
    reasons: Record<string, string>;
  }
  /** Where a plugin was installed from (`plugins::state::Source`). */
  type Source =
    | { kind: 'file'; name: string }
    | { kind: 'dev'; path: string }
    | { kind: 'link'; url: string }
    | { kind: 'catalog'; url: string };
  /** An entry of the signed catalog index as the first question of a link shows it (`plugins/index.rs` `card`). */
  interface CatalogCard {
    id: string;
    version: string;
    name: string;
    names: Record<string, string>;
    description: Record<string, string>;
    author: string | null;
    glyph: string | null;
    /** The package's colored icon from beside the index, a PNG as base64; null without one or when it did not come. */
    icon: { mime: string; data: string } | null;
    /** The package's color, `#rrggbb`. */
    accent: string | null;
    category: string | null;
    hosts: string[];
    userHosts: boolean;
    /** Hosts the player alone loads from: films, subtitles, pictures. */
    mediaHosts: string[];
    avatar: { mime: string; data: string } | null;
  }
  /** A package downloaded for a plugin link and looked at, not installed (`plugins::fetch::Fetched`). */
  interface Fetched {
    ticket: string;
    plugin: Info;
    installed: Info | null;
    /** Its files are the ones the signed catalog index names for its id. */
    catalog: boolean;
    url: string;
  }
  /** A plugin: its manifest and the viewer's decisions (`plugins::Info`). */
  interface Info {
    id: string;
    name: string;
    version: string;
    api: number;
    author: string;
    description: string;
    hosts: string[];
    userHosts: boolean;
    /** Hosts the player alone loads from: films, subtitles, pictures. Never in `fetch`. */
    mediaHosts: string[];
    /** What it asks for, and what it has now; an optional one is granted by `setPermission`. */
    permissions: { name: Permission; reason?: string; optional: boolean; granted: boolean }[];
    sections: Section[];
    settings: boolean;
    /** The plugin's own mark: the path data of a line glyph in a 24 by 24 box, or null. */
    glyph: string | null;
    /** Its colored icon, a PNG as a data URL, or null. */
    icon: string | null;
    /** Its color, `#rrggbb` in lower case, or null. */
    accent: string | null;
    labels: Record<string, Labels>;
    hash: string;
    enabled: boolean;
    /** The viewer approved exactly these files; always true for a developer's folder. */
    approved: boolean;
    /** Addresses of their own the viewer let it reach, `scheme://host:port`. */
    origins: string[];
    /** For a granted name, the addresses of the viewer's network it may lead to, as origins in digits. */
    addresses: Record<string, string[]>;
    /** The certificates the viewer accepted, by `https` origin: SHA-256 fingerprints, 64 small hex digits. */
    pins: Record<string, string[]>;
    level: Level;
    /** Where it was installed from; null for a folder put there by hand and for a package not installed. */
    source: Source | null;
    /** What its isolate's `fetch` is granted, as URLPatterns: the hosts and the origins. */
    fetch: string[];
    /** Why the folder is not a plugin that can run. */
    error: string | null;
  }
  export function list(): Promise<Info[]>;
  /** The package at `path` (a `.fpplugin` file or a folder), looked at and not installed. */
  export function inspect(path: string): Promise<{ plugin: Info; installed: Info | null; incumbent: string }>;
  /** Installs the package at `path` if it is still the one inspected (`hash`) over the record the
   *  inspection showed (`incumbent`: refused as `changed` if it is another now); a new one is off unless `on`. `give` and
   *  `refuse`: the consent sheet's switches of optional permissions, saved with the approval. */
  export function install(path: string, hash: string, incumbent: string, give: Permission[], refuse: Permission[], on: boolean): Promise<Info>;
  /** After the viewer's press on a link's question: the package at `url` (HTTPS, public addresses, at most 16 MiB), refused unless its files have `hash` (`sha256:<hex>`). Started: the `Fetched` comes as `done` for `job`. */
  export function fetchLink(job: number, url: string, hash: string): void;
  /** The same for the one plugin in the latest release of a GitHub repository (`<owner>/<repository>`), refused unless it has the size and the digest GitHub gives. */
  export function fetchGithub(job: number, repository: string): void;
  /** The same for an entry of the signed catalog index, still the release the card showed (`hash`, `package`), or `catalogChanged` before anything is downloaded. */
  export function fetchCatalog(job: number, id: string, hash: string, package_: string): void;
  /** What the signed catalog index says of `id`, and its icon and its author's picture from beside the index (`{mime, data}`, base64, each): the first question of a catalog link. Nothing but the site is asked. Started: the `CatalogCard` comes as `done` for `job`. */
  export function catalogCard(job: number, id: string): void;
  /** An installed plugin's later release in the signed catalog index; `installed` is the version it would replace. */
  export interface CatalogUpdate { id: string; version: string; installed: string; package: string; hash: string }
  /** The installed plugins the signed catalog index lists a later release of; the site is asked for the whole index and told of none. Started: `CatalogUpdate[]` comes as `done` for `job`. */
  export function catalogUpdates(job: number): void;
  /** The answer to a started call (`fetchLink`, `fetchGithub`, `fetchCatalog`, `catalogCard`, `catalogUpdates`, `privateAddresses`). */
  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
  /** Installs a download whose sheet the viewer confirmed (`hash`); a new one is off unless `on`. `give` and `refuse`: the
   *  sheet's switches of optional permissions, saved with the approval. */
  export function installFetched(ticket: string, hash: string, give: Permission[], refuse: Permission[], on: boolean): Promise<Info>;
  /** The viewer said no: the download is deleted. */
  export function forgetFetched(ticket: string): Promise<void>;
  /** `known`: the record runs this plugin from this folder switched `on`, `off`, or `no` (it does not). */
  export interface DevLink { id: string; path: string; build: string; known: 'on' | 'off' | 'no' }
  /** What `fp-plugin dev` registered for developer mode: each plugin's folder and build, `known` when it already runs from it. */
  export function devLinks(): Promise<DevLink[]>;
  /** Developer mode's `devFolder`, bound to the registration's id; `reload` only while the record runs it from this folder, switched on. */
  export function devLink(id: string, path: string, reload: boolean): Promise<Info>;
  /** Runs a plugin from its author's folder, switched on (developer mode). */
  export function devFolder(path: string): Promise<Info>;
  /** Switches a plugin on, approving the files `hash` names with the sheet's switches (`give`, `refuse`), or off. */
  export function setEnabled(id: string, on: boolean, hash: string, give: Permission[], refuse: Permission[]): Promise<Info>;
  export function setLevel(id: string, level: Level): Promise<void>;
  export function setPermission(id: string, permission: Permission, on: boolean): Promise<void>;
  /** The plugin, its stores, its secrets, its grants and its partition. Its isolate has ended first. */
  export function remove(id: string): Promise<void>;
  /** The code of a plugin that is on and whose files are the approved ones. */
  export function source(id: string): Promise<{ main: string; locales: Record<string, Record<string, string>>; hash: string }>;
  /** The addresses the plugin has after one more is granted; for a name, with the private `addresses` it was shown to lead to. */
  export function grantOrigin(id: string, address: string, addresses: string[]): Promise<string[]>;
  /** What the name of `origin` resolves to that is an address of a private network, in digits; nothing for digits. Started: the `string[]` comes as `done` for `job`. */
  export function privateAddresses(job: number, origin: string): void;
  /** The certificate the viewer accepted for a granted `https` origin: its SHA-256 fingerprint. */
  export function pinOrigin(id: string, origin: string, fingerprint: string): Promise<void>;
  export function revokeOrigin(id: string, origin: string): Promise<string[]>;
  /**
   * The plugin's session for mpv to open `url` with: what it reads as its `cookies-file`, and each cookie as
   * `name=value`. With the cookies of `others` the plugin may reach. Rejects for a `url` it may not.
   */
  export function filmCookies(id: string, url: string, others: string[]): Promise<{ file: string; values: string[] } | null>;
  /** Where the plugin's pictures are asked for (`plugins::gate`): a picture's address follows, percent-encoded. */
  export function pictures(id: string): Promise<string>;
  /** The proxy one film of the plugin's is opened through, for mpv's `http-proxy`. */
  export function filmProxy(id: string): Promise<string>;
  /** Blanks `values` and every address since a plugin's film was first opened, in mpv's log. */
  export function blankLog(values: string[], url: string): Promise<void>;
  /** Why pictures and films of the plugin's were refused since the last time this was asked. */
  export function refusals(id: string): Promise<string[]>;
  /** What this build decodes, by FFmpeg's codec names. */
  export function capabilities(): Promise<{ video: string[]; audio: string[]; subtitle: string[] }>;
  /** A plugin's film over the network: whose, its reference, its address now, the plugin's headers. */
  interface RemoteFilm {
    plugin: string;
    reference: string;
    address: string;
    headers: [string, string][];
  }
  /**
   * The opening (`intro`) or the credits (`credits`) of `film` by its sound shared with `others`: returns at once,
   * the answer (`{start, end}` or null) is the `done` event of `job` (plugins_module.rs).
   */
  export function skipFind(job: number, kind: 'intro' | 'credits', film: RemoteFilm, others: RemoteFilm[]): void;
  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}

declare module 'native:importv1' {
  /** A copy of version 1 found on this computer (import_v1.rs). */
  interface Source {
    /** What the other calls name it by. */
    id: string;
    kind: 'installed' | 'portable';
    /** Where it keeps its data: shown for a portable copy. */
    folder: string;
    /** Version 1 has its store open: nothing is read until it quits. */
    running: boolean;
  }
  /** The copies found. A store is not read for this, so one may still hold nothing. */
  export function importFind(): Promise<Source[]>;
  /** A portable copy at a folder the viewer chose (its own folder or its `.data`), or null. */
  export function importAt(folder: string): Promise<Source | null>;
  /**
   * Version 1's stored `frameplayer.*` entries, read from a copy of its store, and what its files hold: how many
   * subtitle fonts (and their size), how many options of its mpv.conf this player does not set, whether its own
   * OpenSubtitles key would come over. Refused with `running` while version 1 has the store open.
   */
  export function importRead(id: string): Promise<{
    entries: [string, string][];
    files: { fonts: number; fontBytes: number; options: number; apiKey: boolean };
  }>;
  /** Copies the files asked for; answers how many of each came over. */
  export function importFiles(id: string, fonts: boolean, options: boolean, apiKey: boolean): Promise<{ fonts: number; options: number; apiKey: boolean; failed: number }>;
}

declare module 'native:neural' {
  /** Whether this system and this libmpv can run the networks, whether they are here, and what there is to download. */
  export function neuralInfo(): Promise<{ supported: boolean; installed: boolean; bytes: number; library: boolean }>;
  /** Downloads them from their author; answered by `done`. */
  export function neuralInstall(job: number): void;
  export function neuralCancel(): void;
  /** Deletes them and what was made from them; the error, or null. */
  export function neuralRemove(): Promise<string | null>;
  /** What the filter in use is doing, null with none. */
  export function neuralState(): import('./neural').NeuralState | null;
  export function neuralSpeed(speed: number): void;
  export function neuralWanted(wanted: boolean): void;
  /** Whether this player can make frames between the film's own. */
  export function motionSupported(): Promise<boolean>;
  /** What that filter is doing, null with none. */
  export function motionState(): import('./neural').MotionState | null;
  export function motionShow(speed: number, still: boolean, crowded: boolean): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; error?: string }) => void): () => void;
  /** The download's whole percent. */
  export function on(event: 'progress', handler: (percent: number) => void): () => void;
  export function on(event: 'state', handler: (state: import('./neural').NeuralState | null) => void): () => void;
  export function on(event: 'motion', handler: (state: import('./neural').MotionState | null) => void): () => void;
}

declare module 'native:ytdlp' {
  /** Where yt-dlp is and whether it is the player's own copy; `version` is always null (reading it means running it). */
  export function ytdlpStatus(): Promise<{ path: string | null; managed: boolean; version: string | null }>;
  /** Downloads the player's own copy; the `done` event answers the version it says it is. */
  export function ytdlpInstall(job: number): void;
  /** Updates the player's own copy with yt-dlp's updater; the `done` event answers the version after it. */
  export function ytdlpUpdate(job: number): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
  /** The download's whole percent. */
  export function on(event: 'progress', handler: (percent: number) => void): () => void;
}

/** Build-time switch (vite.config.ts `define`): `always` opens onboarding at every start without a file. */
declare const __FP_ONBOARDING__: string;

declare module 'native:share' {
  /** Every call takes a `job` number and returns at once; its answer is the `done` event (share_module.rs). */
  type Job = number;
  /** `route`: the torrents' way out (`net_route.rs`). Answers `{key, mark, size}`. */
  export function shareSend(job: Job, path: string, route: unknown): void;
  /** Answers `{offer}`, or fails with `no-space`. */
  export function shareTake(job: Job, key: string, mark: unknown, size: number, route: unknown): void;
  export function shareMember(job: Job, who: string, offer: unknown): void;
  export function shareForget(job: Job, who: string): void;
  /** Answers `ShareStatus` (host/share.ts), null without a share. */
  export function shareStatus(job: Job): void;
  export function shareStop(job: Job): void;

  export function on(event: 'done', handler: (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => void): () => void;
}
