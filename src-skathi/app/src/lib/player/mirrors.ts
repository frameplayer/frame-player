/**
 * What mpv is observed for, and the one way a report reaches a mirror. `OBSERVED` is the list
 * handed to mpv in this order, `RESYNC` is typed against it, and the observer and the 1 s sweep
 * share `applyProperty`.
 */

import {
  getProperty,
  type MpvEventFromProperties,
  type MpvObservableProperty,
} from '$host/mpv';

import { demo, demoPosition, holdsMirror } from '../demo.svelte';
import { loadChapters } from './chapters';
import { syncSdrColor } from './filters';
import { Setpoint } from './setpoint';
import { player } from './state.svelte';
import { loadTracks } from './tracks';

export const OBSERVED = [
  ['pause', 'flag'],
  ['time-pos', 'double', 'none'],
  ['duration', 'double', 'none'],
  ['filename', 'string', 'none'],
  ['path', 'string', 'none'],
  ['media-title', 'string', 'none'],
  ['volume', 'double'],
  ['mute', 'flag'],
  ['speed', 'double'],
  ['loop-file', 'string', 'none'],
  ['eof-reached', 'flag', 'none'],
  ['playlist-pos', 'int64'],
  ['playlist-count', 'int64'],
  ['dwidth', 'int64', 'none'],
  ['dheight', 'int64', 'none'],
  // How far the VO turns the picture: the file's own rotation plus `video-rotate`.
  // `dwidth`/`dheight` are the size before that turn.
  ['video-out-params/rotate', 'int64', 'none'],
  ['sub-delay', 'double', 'none'],
  ['audio-delay', 'double', 'none'],
  // For the subtitle menu's tick, a factor from the viewer's mpv.conf included.
  ['sub-speed', 'double', 'none'],
  // The VO exists and paints its field (black, by force-window). The page keeps an opaque fill over
  // the transparent window until then.
  ['vo-configured', 'flag'],
  // Tracks keep appearing after `file-loaded` (external files by sub-auto, lazily parsed
  // containers). The counter, never `track-list` itself: observing a node crashes the process.
  ['track-list/count', 'int64', 'none'],
  // As above: not final at `file-loaded` for every container, and `chapter-list` is a node.
  ['chapter-list/count', 'int64', 'none'],
  ['chapter', 'int64', 'none'],
  // Lyrics of an audio file: the audio screen covers mpv's own drawing and draws the line itself.
  ['sub-text', 'string', 'none'],
  // Where sublines.lua drew the second subtitle, for its grab handle: "x0 y0 x1 y1" in fractions of
  // the window, "" for none. One report per cue.
  ['user-data/sublines/second', 'string', 'none'],
  // The main line's place, by the same script, for a plain-text track: "x0 y0 x1 y1 pos range".
  ['user-data/sublines/main', 'string', 'none'],
  // How tall one and two lines are in the style in force, by the same script (bar-clear.ts).
  ['user-data/sublines/room', 'string', 'none'],
  // The fill of the initial cache in percent, and playback stalled waiting for it. Both are absent
  // for a local file. The A–B points below are strings: an unset one reads back as "no", and as a
  // double as nothing.
  ['cache-buffering-state', 'int64', 'none'],
  ['paused-for-cache', 'flag', 'none'],
  // Bytes a second, for the chip a stream's stall raises (TopBar). Absent without a cache.
  ['cache-speed', 'int64', 'none'],
  // The end of what a stream has cached ahead, for the seekbar. Never `demuxer-cache-state`, which
  // is a node.
  ['demuxer-cache-time', 'double', 'none'],
  ['ab-loop-a', 'string', 'none'],
  ['ab-loop-b', 'string', 'none'],
  ['video-rotate', 'int64', 'none'],
  ['video-aspect-override', 'double', 'none'],
  ['panscan', 'double', 'none'],
  // `WxH+X+Y`, or empty for none. dwidth/dheight follow it, and with them the hover preview's
  // shape; the window applies it to the decoder's size itself (`decodedShape`).
  ['video-crop', 'string', 'none'],
  // Observed the whole time, not read when the info panel opens: what the panel needs is when the
  // last drop landed. `vo-delayed-frame-count` is left out: it moves only under
  // `video-sync=display-*`.
  ['frame-drop-count', 'int64', 'none'],
  ['decoder-frame-drop-count', 'int64', 'none'],
  // The transfer function as it enters the filter chain, the file's or mpv's guess (`bt.1886` for
  // video, `srgb` for an RGB image). Not `video-out-params`, which the SDR color mode's own filter
  // changes. Not known at `file-loaded` yet.
  ['video-params/gamma', 'string', 'none'],
  // The picture as the decoder hands it over, in one batch: the window's shape is built from these.
  // `dwidth`/`dheight` are the VO's, which still paints `force-window`'s 960×540 field while a file
  // opened mid-way decodes up to its start (160 ms measured). `w`/`h` come before the first frame,
  // from the codec; `dw`, `dh` and `rotate` say a frame exists.
  ['video-params/w', 'int64', 'none'],
  ['video-params/h', 'int64', 'none'],
  ['video-params/dw', 'int64', 'none'],
  ['video-params/dh', 'int64', 'none'],
  ['video-params/rotate', 'int64', 'none'],
  // The VO's surface in device pixels and the picture's margins in it: how far the picture is
  // enlarged, which decides whether an upscaling shader runs (upscale-plan.ts).
  ['osd-dimensions/w', 'int64', 'none'],
  ['osd-dimensions/h', 'int64', 'none'],
  ['osd-dimensions/ml', 'int64', 'none'],
  ['osd-dimensions/mr', 'int64', 'none'],
  ['osd-dimensions/mt', 'int64', 'none'],
  ['osd-dimensions/mb', 'int64', 'none'],
] as const satisfies ReadonlyArray<MpvObservableProperty>;

export type ObservedName = (typeof OBSERVED)[number][0];

/// One property-change report, narrowed to what `OBSERVED` can produce, so `data` is typed per
/// property.
type PropertyChange = MpvEventFromProperties<(typeof OBSERVED)[number]>;

/**
 * Which mirrors the 1 s sweep re-reads, because mpv's event queue can overflow and drop a
 * property-change. `false` is for what mpv re-reports anyway and what must not be swept; a value
 * that is set once and then stands needs `true`. A `Record`, so a newly observed property is a
 * compile error until somebody decides.
 */
const RESYNC: Record<ObservedName, boolean> = {
  pause: true,
  volume: true,
  mute: true,
  speed: true,
  'vo-configured': true,
  'eof-reached': true,
  'sub-delay': true,
  'audio-delay': true,
  'sub-speed': true,
  chapter: true,
  // Everything about neighbors is computed from it: wrong, "the next entry" is the file already
  // playing.
  'playlist-pos': true,
  'playlist-count': true,
  // `setPicture` writes these without touching the mirror, so they depend on the event entirely.
  'ab-loop-a': true,
  'ab-loop-b': true,
  'video-rotate': true,
  'video-aspect-override': true,
  panscan: true,
  'video-crop': true,
  // A dropped `false` would leave "waiting for data" standing over playing video.
  'paused-for-cache': true,
  // The sweep dates a drop up to a second late; a lost event would hide it until the next one.
  'frame-drop-count': true,
  'decoder-frame-drop-count': true,
  // A lost change would draw an HDR film through the SDR filter. `syncSdrColor` acts only on a
  // change, so the sweep is cheap.
  'video-params/gamma': true,
  // Lost, the window would keep the previous file's shape.
  'video-params/w': true,
  'video-params/h': true,
  'video-params/dw': true,
  'video-params/dh': true,
  'video-params/rotate': true,
  // Re-reported at the next resize only, which a window left alone never has.
  'osd-dimensions/w': true,
  'osd-dimensions/h': true,
  'osd-dimensions/ml': true,
  'osd-dimensions/mr': true,
  'osd-dimensions/mt': true,
  'osd-dimensions/mb': true,
  // Reported only on a change: a rate that dropped to zero would stand. Cleared with the source
  // (`path`).
  'cache-speed': true,
  'demuxer-cache-time': true,

  // Re-reported by mpv on its own, so a dropped one costs a tick at most.
  'time-pos': false,
  duration: false,
  'cache-buffering-state': false,
  // Re-reported at the next line.
  'sub-text': false,
  // The next cue reports it again.
  'user-data/sublines/second': false,
  'user-data/sublines/main': false,
  // Said once per style and track.
  'user-data/sublines/room': true,
  'dwidth': false,
  'dheight': false,
  // Lost, an upright clip would keep a landscape window.
  'video-out-params/rotate': true,
  // What is open. Never swept: the sweep does not call the `property` hook, which is where the work
  // of a change is done (flushing the position, releasing a torrent), so the mirror would move and
  // the work stay undone.
  filename: false,
  path: false,
  'media-title': false,
  // Ours, written to mpv and never read back: `all` on a one-entry playlist would look like `one`.
  'loop-file': false,
  // Triggers for a list re-read, not mirrors. A queue overflow calls `loadTracks`/`loadChapters`
  // directly.
  'track-list/count': false,
  'chapter-list/count': false,
};

/**
 * When `time-pos` last arrived, on the monotonic clock. Not `$state`: it changes several times a
 * second and nothing renders from it.
 */
let timePosAt = 0;

/**
 * Where playback is now: the mirror extrapolated from its last report at the current speed. For
 * comparing with a shared timeline, where the mirror's age (tens of milliseconds) would be a
 * systematic error.
 */
export function positionNow(maxAhead = 1): number {
  if (player.paused || player.eofReached || !timePosAt) return player.timePos;
  const ahead = (performance.now() - timePosAt) / 1000;
  // A report older than this means a stall or a queue overflow, and extrapolating would invent a
  // position. The seekbar's knob asks for less: a film reports every frame.
  if (ahead > maxAhead) return player.timePos;
  return player.timePos + ahead * player.speed;
}

/**
 * Resolve when mpv reports that playback has restarted, or after `ms`. `command('seek', …)`
 * resolves when mpv accepts the command, with `time-pos` still before the jump.
 */
export function waitPlaybackSettled(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    playbackRestartWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

let playbackRestartWaiters: Array<() => void> = [];

/// Called from the `playbackRestart` hook: releases everyone waiting above.
export function notePlaybackRestart() {
  const waiting = playbackRestartWaiters;
  playbackRestartWaiters = [];
  for (const w of waiting) w();
}

/**
 * Resolve when mpv next reports a different `time-pos`, or after `ms`: a frame step has no
 * `playback-restart`. A wake-up, not a verdict: mpv folds changes together, so a position that went
 * away and came back sends nothing, and `waitMovedFrom` in frame-step.svelte.ts confirms with a
 * read.
 */
export function waitTimePosChange(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timePosWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

let timePosWaiters: Array<() => void> = [];

/// The volume the page last wrote, which the mirror shows until mpv reports it
/// (`setVolume` in commands.ts, setpoint.ts).
export const volumeSetpoint = new Setpoint();

/**
 * Write one property-change into its mirror. **Both paths go through here**: the observer and the 1
 * s sweep.
 */
export function applyProperty(ev: PropertyChange) {
  // A demo answers for these itself (demo.svelte.ts).
  if (holdsMirror(ev.name)) return;
  switch (ev.name) {
    case 'pause': player.paused = ev.data; break;
    case 'time-pos': {
      const before = player.timePos;
      player.timePos = demo.on ? demoPosition(ev.data ?? 0) : (ev.data ?? 0);
      timePosAt = performance.now();
      if (player.timePos !== before && timePosWaiters.length) {
        const waiting = timePosWaiters;
        timePosWaiters = [];
        for (const w of waiting) w();
      }
      break;
    }
    case 'duration': player.duration = ev.data ?? 0; break;
    case 'filename': player.filename = ev.data; break;
    case 'path':
      player.filePath = ev.data;
      player.cacheSpeed = null;
      player.cacheTime = null;
      break;
    case 'media-title': player.mediaTitle = ev.data; player.mediaTitleOf = player.filePath; break;
    case 'volume':
      // Not an echo of a write the page has already moved past (`Setpoint`).
      if (volumeSetpoint.accept(ev.data, performance.now())) player.volume = ev.data;
      break;
    case 'mute': player.muted = ev.data; break;
    case 'speed': player.speed = ev.data; break;
    case 'sub-delay': player.subDelay = ev.data ?? 0; break;
    case 'audio-delay': player.audioDelay = ev.data ?? 0; break;
    case 'sub-speed': player.subSpeed = ev.data ?? 1; break;
    // Ours, never read back (see `RESYNC`).
    case 'loop-file': break;
    case 'eof-reached': player.eofReached = ev.data ?? false; break;
    case 'playlist-pos': player.playlistPos = ev.data; break;
    case 'playlist-count': player.playlistCount = ev.data; break;
    case 'dwidth': player.videoW = ev.data ?? 0; break;
    case 'dheight': player.videoH = ev.data ?? 0; break;
    case 'video-out-params/rotate': player.voRotate = ev.data ?? 0; break;
    case 'vo-configured': player.voConfigured = ev.data; break;
    case 'track-list/count': void loadTracks(); break;
    case 'chapter-list/count': void loadChapters(); break;
    case 'chapter': player.chapterIndex = ev.data ?? -1; break;
    case 'sub-text': player.subText = ev.data ?? ''; break;
    case 'user-data/sublines/second': player.secondBox = ev.data ?? ''; break;
    case 'user-data/sublines/main': player.mainBox = ev.data ?? ''; break;
    case 'user-data/sublines/room': player.lineRoom = ev.data ?? ''; break;
    case 'cache-buffering-state': player.cacheBuffering = ev.data; break;
    case 'paused-for-cache': player.stalled = ev.data ?? false; break;
    case 'cache-speed': player.cacheSpeed = ev.data; break;
    case 'demuxer-cache-time': player.cacheTime = ev.data; break;
    case 'ab-loop-a': player.loopA = parseAbPoint(ev.data); break;
    case 'ab-loop-b': player.loopB = parseAbPoint(ev.data); break;
    case 'video-rotate': player.videoRotate = ev.data ?? 0; break;
    case 'video-aspect-override': player.aspectOverride = ev.data ?? -2; break;
    case 'panscan': player.panscan = ev.data ?? 0; break;
    case 'video-crop': player.videoCrop = ev.data ?? ''; break;
    case 'frame-drop-count': player.dropVo.note(ev.data); break;
    case 'decoder-frame-drop-count': player.dropDecoder.note(ev.data); break;
    case 'video-params/gamma':
      player.sourceTransfer = ev.data;
      syncSdrColor();
      break;
    case 'video-params/w': player.decoded.w = ev.data ?? 0; break;
    case 'video-params/h': player.decoded.h = ev.data ?? 0; break;
    case 'video-params/dw': player.decoded.dw = ev.data ?? 0; break;
    case 'video-params/dh': player.decoded.dh = ev.data ?? 0; break;
    case 'video-params/rotate': player.decoded.rotate = ev.data ?? 0; break;
    case 'osd-dimensions/w': player.osd.w = ev.data ?? 0; break;
    case 'osd-dimensions/h': player.osd.h = ev.data ?? 0; break;
    case 'osd-dimensions/ml': player.osd.ml = ev.data ?? 0; break;
    case 'osd-dimensions/mr': player.osd.mr = ev.data ?? 0; break;
    case 'osd-dimensions/mt': player.osd.mt = ev.data ?? 0; break;
    case 'osd-dimensions/mb': player.osd.mb = ev.data ?? 0; break;
  }
}

/**
 * Re-read the mirrors a dropped property-change could have left stale: on a timer and after a queue
 * overflow. One property failing does not end the sweep: unavailable ones are routine between
 * files.
 */
export async function resyncState() {
  if (!player.ready) return;
  for (const [name, format, missing] of OBSERVED) {
    if (!RESYNC[name]) continue;
    let data: unknown;
    try {
      data = await getProperty(name, format);
    } catch {
      // Unavailable: null is the answer for a property declared `none`; anything else keeps what it
      // had.
      if (missing !== 'none') continue;
      data = null;
    }
    // `format` came off the same row as `name`, which the checker cannot follow across a union.
    applyProperty({ event: 'property-change', id: 0, name, data } as PropertyChange);
  }
}

/// mpv answers an unset loop point with the literal "no".
function parseAbPoint(raw: string | null): number | null {
  if (!raw || raw === 'no') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}
