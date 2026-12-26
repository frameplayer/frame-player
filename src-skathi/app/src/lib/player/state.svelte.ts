/**
 * The mirrors: `player`, the one object every importer holds, and the types of its fields. Written
 * by `mirrors.ts` (mpv's reports) and by the commands that move a mirror ahead of the report.
 */

import { APP_NAME } from '../app-name';
import { displayName } from '../format';
import type { OsdBox } from '../upscale-plan';
import type { DecodedPicture } from '../window-fit';

export interface Track {
  id: number;
  /// The track in the main slot (`sid` for subtitles). **Not** mpv's own `selected`, which is also
  /// true of the track in `secondary-sid`.
  selected: boolean;
  /// Subtitles only: the track shown in the second slot (`secondary-sid`).
  secondary: boolean;
  label: string;
  /// The label's facts (a title, a language), drawn apart (`Parts`) where the track is listed.
  /// Absent on a track made by hand (tests).
  parts?: string[];
  /// Kept raw: they identify "the same track" in a different file, see TrackDesc.
  lang: string | null;
  title: string | null;
  codec: string | null;
  forced: boolean;
  /// Added by `sub-add`/`audio-add` or found by `sub-auto`, not in the container. Only such a track
  /// can be removed: mpv's `sub-remove` works on external files only.
  external: boolean;
  /// The external file behind it, when there is one.
  path: string | null;
  /// Channel count from the demuxer, audio tracks only. Above 6 a cast's E-AC-3 transcode needs a
  /// 5.1 fold-down; a stereo source must not get one, which would be an upmix.
  channels: number | null;
  /// Sample rate from the demuxer, audio tracks only: a sound file's lossless track above 96 kHz is
  /// re-encoded for a Cast receiver (`cast/sound.ts`). Absent on a track made by hand (tests).
  sampleRate?: number | null;
}

/**
 * Repeat: off → everything → this one. `all` is mpv's `loop-playlist` alone, which on a one-entry
 * playlist repeats the file. The mode is our state and is written to mpv, not cycled there: mpv
 * never changes it.
 */
export type LoopMode = 'off' | 'all' | 'one';

export interface Chapter {
  /// Position in `chapter-list`, which is also what the `chapter` property holds.
  index: number;
  /// Start time in seconds.
  time: number;
  /// As in the container; null when it has none. Raw, so nameless chapters follow the interface
  /// language (see `chapterTitle`).
  title: string | null;
}

export type SdrColor = 'mpv' | 'system';

/**
 * One of mpv's cumulative drop counters, plus when it last moved: every seek costs a few frames, so
 * only the moment tells a fault from an ordinary count.
 */
class DropCounter {
  count = $state(0);
  /// The last increase and when it landed; null if nothing was lost since this file opened.
  last = $state<{ delta: number; at: number } | null>(null);

  note(value: number | null) {
    const next = value ?? 0;
    // Going backward is a new file: the counters are per file.
    if (next < this.count) this.last = null;
    else if (next > this.count) this.last = { delta: next - this.count, at: Date.now() };
    this.count = next;
  }
}

class Player {
  ready = $state(false);
  initError = $state<string | null>(null);
  /// mpv refused something in the viewer's mpv.conf, and the player runs without that file. mpv's
  /// message, which names the option.
  confError = $state<string | null>(null);

  /// As in mpv: pause is never set at init, so an idle player is unpaused.
  paused = $state(false);
  timePos = $state(0);
  duration = $state(0);
  filename = $state<string | null>(null);
  filePath = $state<string | null>(null);
  mediaTitle = $state<string | null>(null);
  /// The path open when `mediaTitle` last arrived: `path` and `media-title` are separate events, so
  /// for a moment after a switch the title is the previous file's. Compared by whoever needs one
  /// path's title.
  mediaTitleOf: string | null = null;
  volume = $state(100);
  muted = $state(false);
  speed = $state(1);
  subDelay = $state(0);
  audioDelay = $state(0);
  subSpeed = $state(1);
  loopMode = $state<LoopMode>('off');
  eofReached = $state(false);
  playlistPos = $state(0);
  playlistCount = $state(0);

  /// dwidth/dheight — the video size including aspect.
  videoW = $state(0);
  videoH = $state(0);
  /// `video-out-params/rotate`: the VO's turn on top of that size, in degrees. The shape on screen
  /// is `pictureShape` of the three.
  voRotate = $state(0);

  /// `vo-configured`: the VO exists and is painting. The page drops its dark backdrop on this.
  voConfigured = $state(false);

  audioTracks = $state<Track[]>([]);
  subTracks = $state<Track[]>([]);
  /// Video tracks to watch, cover art (`albumart`) left out. Zero with audio tracks present makes
  /// the file an audio file (`audio-screen.svelte.ts`).
  pictureTracks = $state(0);
  /// A video track depends on another (Dolby Vision's enhancement layer in a track of its own,
  /// mpv's `dependent`): mpv pairs the two after every filter of ours, so smooth motion stays out.
  layeredVideo = $state(false);
  /// The file the lists above were read for: until they are re-read after a change they are the
  /// previous file's.
  tracksOf = $state<string | null>(null);
  /// How many times mpv has said `file-loaded`, the same file reopened included, which the `path`
  /// mirror cannot tell (mpv coalesces it). Not reactive: compared, never drawn.
  fileLoads = 0;

  /// `sub-text`: the line being shown, as plain text. Only the audio screen reads it.
  subText = $state('');
  /// Where the second subtitle is drawn (sublines.lua): "x0 y0 x1 y1" in fractions of the window,
  /// "" for none.
  secondBox = $state('');
  /// Where the main line is: "x0 y0 x1 y1 pos range" for a plain-text track, "" otherwise.
  mainBox = $state('');
  /// How tall lines of text are (`user-data/sublines/room`, bar-clear.ts), "" until measured.
  lineRoom = $state('');
  /// Fill of the network cache, 0..100; null without one, as for a local file.
  cacheBuffering = $state<number | null>(null);
  /// Playback is stopped waiting for the network, not by the viewer.
  stalled = $state(false);
  /// How fast it is filling, bytes a second.
  cacheSpeed = $state<number | null>(null);
  /// The last timestamp the demuxer has cached, seconds: the end of a stream's band on the seekbar.
  cacheTime = $state<number | null>(null);

  /// Frames that arrived too late to show (the video output) and frames the decoder could not keep
  /// up with: "could not be put on screen" against "could not be produced".
  dropVo = new DropCounter();
  dropDecoder = new DropCounter();

  /// A–B loop points in seconds, or null when unset.
  loopA = $state<number | null>(null);
  loopB = $state<number | null>(null);

  get hasAbLoop(): boolean {
    return this.loopA !== null && this.loopB !== null;
  }

  /// Volume normalization (a labeled `af` filter). Ours to remember: mpv answers `af` in an escaped
  /// form.
  normalize = $state(false);

  /// Whether the volume may go past 100 (`applyAmplify`). Ours to remember: `volume-max` is the
  /// ceiling, not the choice.
  amplify = $state(true);

  /// An SDR picture's tone curve on macOS: mpv's reading of BT.709 or QuickTime's
  /// (`applySdrColor`). Ours to remember.
  sdrColor = $state<SdrColor>('mpv');
  /// The video's transfer function before any filter (`video-params/gamma`), mpv's guess included.
  sourceTransfer = $state<string | null>(null);
  /// `video-params/{w,h,dw,dh,rotate}`: the decoder's picture, zeros with no frame decoded. With
  /// `videoCrop` it gives the window's shape (`decodedShape`).
  decoded = $state<DecodedPicture>({ w: 0, h: 0, dw: 0, dh: 0, rotate: 0 });
  /// `osd-dimensions/{w,h,ml,mr,mt,mb}`: the VO's surface in device pixels and the margins around
  /// the picture (negative when it overflows).
  osd = $state<OsdBox>({ w: 0, h: 0, ml: 0, mr: 0, mt: 0, mb: 0 });

  /// Picture geometry, per file. A negative `aspectOverride` means the container's; mpv's default
  /// is -2.
  videoRotate = $state(0);
  aspectOverride = $state(-2);
  panscan = $state(0);
  /// `video-crop` as mpv reports it: `WxH+X+Y`, or empty for none.
  videoCrop = $state('');

  chapters = $state<Chapter[]>([]);
  /// The file `chapters` was read from: the list is read a moment after the path changes, and until
  /// then it is the previous file's.
  chaptersOf = $state<string | null>(null);
  /// The list is a plugin's service's (`Film.chapters`), not mpv's: a jump to one is a seek to its
  /// time.
  chaptersFromService = $state(false);
  /// Index of the chapter being played, or -1 when the file has none.
  chapterIndex = $state(-1);

  /// Path of the user's mpv.conf, for the settings dialog footer.
  mpvConfPath = $state<string | null>(null);

  get hasFile(): boolean {
    return this.filename !== null;
  }

  /// A single chapter over the whole file is what containers write when they have none.
  get hasChapters(): boolean {
    return this.chapters.length > 1;
  }

  /// `media-title` when it is a title: the container's, or yt-dlp's for a link. With neither, mpv
  /// answers its `filename` there.
  get ownTitle(): string | null {
    const title = this.mediaTitle;
    return title && title !== this.filename ? title : null;
  }

  get displayTitle(): string {
    const own = this.ownTitle;
    if (own) return own;
    // The file name, tidied: a link's carries a query, a release's is words joined by dots. A file
    // on disk keeps its `#` and `?`.
    const local = !!this.filePath && !/^[a-z][a-z0-9+.-]*:\/\//i.test(this.filePath.trim());
    return this.filename ? displayName(this.filename, local) || APP_NAME : APP_NAME;
  }
}

export const player = new Player();
