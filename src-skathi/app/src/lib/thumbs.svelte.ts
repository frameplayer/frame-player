/**
 * Seekbar hover thumbnails (docs/rules/thumbnails.md). The host owns the decoding and the disk cache; this side asks
 * for a position and keeps the blob URLs alive.
 *
 * While the cursor moves, frames come from the storyboard grid: instant, but quantized to its step. When it rests,
 * the exact frame may replace the grid one.
 */

import { hasPreviewCore, previewAsked, previewFrame, streamCells, streamCellsEnd, thumbGet, thumbLayered, thumbShow, thumbStart, thumbStop } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';

import { crop } from './crop.svelte';
import { parseRect } from './crop-geometry';
import { isDemoSource } from './demo.svelte';
import { EXACT_LIMIT_DEFAULT, EXACT_LIMIT_MAX, EXACT_MODE_DEFAULT, EXACT_LIMIT_MIN, isAutoOff, isTransient, parseExactLimit, parseExactPrefs, type ExactMode } from './exact-mode';
import { isNetworkSource, player, soundOnly } from './player.svelte';
import { parseTorrentUrl } from './source';
import { positionBuffered } from './torrent.svelte';

class Thumbs {
  /// The file is still downloading: there is no grid, so a preview comes only when the cursor rests, and only over a
  /// stretch that has arrived.
  partial = $state(false);
  /// The source is a link: nothing of it is decoded on our own account, which would pull the stream a second time.
  /// Over what playback has loaded there are cells made of mpv's own cache (`streamHave`); elsewhere the host's
  /// preview core answers a resting cursor with one request, whatever the setting says: Off would leave no preview
  /// at all.
  stream = $state(false);
  /// No preview of this position could be had: the popup says so instead of showing an empty frame.
  missed = $state(false);
  /// The hover popup is worth showing a frame in. **Not** the same as "the source is local": a torrent turns this on
  /// some way into playback.
  available = $state(false);
  src = $state<string | null>(null);
  /// `src` while it is fading in over the frame it replaces (`base`).
  fading = $state<string | null>(null);
  /// The last frame known to have its picture, kept as an element of its own under `src` until `src` has one too
  /// (`thumbLoaded`): an <img> paints nothing until its source has decoded, nor does a background. Null after a file
  /// change, so no frame of another file is ever shown.
  base = $state<string | null>(null);
  /// The frames shown lately, oldest first: each keeps its element, hidden. Skathi gives a source back the moment
  /// no element shows it, and in that frame the pictures still on screen are blank: so frames are given back when
  /// the popup closes (`thumbsClosed`), and while it is open only past `KEPT_OPEN`.
  kept = $state<string[]>([]);
  /// The loader: raised only once a request has taken `LOADER_DELAY_MS`.
  loading = $state(false);
  /// Whether to replace the storyboard frame with the exact one when the cursor rests (`exact-mode.ts`). Off, the
  /// preview never changes under a still cursor, at the price of showing the nearest grid frame, up to 5 s away on
  /// a long film. Auto leaves it to the host's measurements.
  mode = $state<ExactMode>(EXACT_MODE_DEFAULT);
  /// Auto's limit on the time to the exact frame, ms (`exact-mode.ts`).
  limitMs = $state(EXACT_LIMIT_DEFAULT);
  /// The position whose exact frame the host's preview core has drawn on its own layer under the page
  /// (`<sk-layer name="preview">`), or null: the popup then shows that layer. The core is playback's own decoder and
  /// renderer a second time, so the frame is the one a click lands on, in playback's colors, HDR included.
  live = $state<number | null>(null);
  /// Where that layer goes: the inside of the popup's outline, in CSS px of the window (`PreviewLayer`).
  liveBox = $state<{ x: number; y: number; w: number; h: number; r: number } | null>(null);
  /// The storyboard cell the host has drawn on that same layer, by its grid key, or null. Only for an HDR file
  /// playing as HDR (`thumbLayered`): the page's JPEGs are tone-mapped SDR, and would change brightness at every
  /// rest.
  cell = $state<number | null>(null);
  get layered(): boolean {
    return this.live !== null || this.cell !== null;
  }
}

export const thumbs = new Thumbs();

const PREFS_KEY = 'frameplayer.thumbs';

export function loadThumbPrefs() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(PREFS_KEY);
  } catch {
    // no storage: the default stays
  }
  thumbs.mode = parseExactPrefs(raw);
  thumbs.limitMs = parseExactLimit(raw);
}

function saveThumbPrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: thumbs.mode, limitMs: thumbs.limitMs }));
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

export function setExactLimit(ms: number) {
  thumbs.limitMs = Math.min(EXACT_LIMIT_MAX, Math.max(EXACT_LIMIT_MIN, ms));
  // The host judges its kept time against the new limit: a file it had turned off is asked again.
  autoOff = null;
  saveThumbPrefs();
}

export function setExactMode(mode: ExactMode) {
  thumbs.mode = mode;
  if (mode === 'off') clearTimeout(settleTimer);
  // The host's verdict, which Always overrides: asked again from the next rest.
  autoOff = null;
  saveThumbPrefs();
}

/// A file whose kind the host's Auto turned the exact frame off for: not asked again while it is open.
let autoOff: string | null = null;

/// Whether a resting cursor asks for the exact frame. Where there is no grid it is the only preview there is, and the
/// setting does not get a say. Where a link has cells Auto keeps them: it judges this machine, not the network.
function exactWanted(pos: number): boolean {
  if (thumbs.stream) return thumbs.mode === 'always' || !streamCovered(pos);
  if (thumbs.partial) return true;
  if (thumbs.mode === 'auto') return autoOff === null || autoOff !== thumbPath;
  return thumbs.mode === 'always';
}

/// Grid cells, keyed by cell index. Exact frames are keyed by PTS and the two spaces overlap numerically (cell 12 vs
/// 12.0 s), hence two maps.
const cache = new Map<number, string>();
const exactCache = new Map<number, string>();
/// Exact frames accumulate one per rest; the grid map is bounded by the file's cell count.
const EXACT_CACHE_MAX = 48;
let trailing: ReturnType<typeof setTimeout> | undefined;
let throttledAt = 0;
let reqSeq = 0;
/// The newest request for a grid frame.
let gridSeq = 0;
let startedFor: string | null = null;
/// How long the cursor must sit still before the exact frame is fetched. Shorter than scheduleDragSettle()'s 120
/// ms, which gates a seek of the video: pointer moves arrive every 8–17 ms, so this is already not moving.
const SETTLE_MS = 70;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let exactShownAt: number | null = null;
let exactShownSrc: string | null = null;
/// One exact request in flight at a time: each costs a GOP of software decode (120 ms on 1080p, up to 1.9 s on 4K60
/// VP9), and a slow sweep across the bar could queue seconds of it.
let exactInFlight = false;
let exactPending = false;
/// The page's current hover position, so a queued request reads where the cursor is NOW.
let hoverAt: (() => number | null) | null = null;
/// How long the replaced frame stays under one that is fading in. It has to outlast `.thumb.fadein`'s animation in
/// SeekBar.svelte, or what is behind the popup shows through.
const FADE_HOLD_MS = 260;
let fadeTimer: ReturnType<typeof setTimeout> | undefined;
/// Longer than a storyboard cell's usual round trip, so a moving cursor never sees the loader.
const LOADER_DELAY_MS = 200;
let loaderTimer: ReturnType<typeof setTimeout> | undefined;
function loaderOff() {
  clearTimeout(loaderTimer);
  thumbs.loading = false;
}

/// While a television owns playback, the storyboard is a prefetch for a gesture nobody is making, at three threads
/// of software decoding. Hovering still works: a cell with no cached frame is decoded on demand. Set by the cast
/// session, so that this module need not read it.
let suspended = false;

export function suspendThumbs(on: boolean) {
  suspended = on;
  // Resumes rather than restarts: `startedFor` is only set once something actually started.
  if (!on) maybeStartThumbs();
}

/**
 * Starts the background storyboard once both the path and the duration are known. Called from both: mpv's event order
 * between the two is not guaranteed.
 */
export function maybeStartThumbs() {
  const src = player.filePath;
  // A link is closed: what was made of it goes with it (a file's storyboard stays for its next opening).
  if (!src && thumbs.stream) {
    resetThumbCache();
    startedFor = null;
  }
  if (suspended || !src || player.duration <= 0 || startedFor === src) return;
  // Onboarding's demo has no frames to decode; its preview is dressed by hand.
  if (isDemoSource(src)) return;
  // Nor has a song. A file taken for one by its extension that turns out to have a picture is started once its tracks
  // say so (audio-screen.svelte.ts).
  if (soundOnly(player)) {
    if (startedFor) dropStoryboard();
    return;
  }

  // Never a storyboard for a stream: it decodes the WHOLE file, which would be pulled a second time. A link gets
  // `startStream` instead.
  //
  // **A torrent is the exception, once the file has arrived.** `torrent_local_path` says whether it is *complete*,
  // which is load-bearing: a stretch that has not arrived reads back as zeros rather than failing.
  if (isNetworkSource(src)) {
    const ref = parseTorrentUrl(src);
    if (!ref) {
      startStream(src);
      return;
    }
    // `startedFor` is set only once something starts, so this stays retryable: the status poll calls back here when
    // the torrent's file completes. Nothing of the file before it is left meanwhile: a link's cells would be taken
    // for the torrent's.
    if (startedFor !== null || torrentFor !== src) {
      resetThumbCache();
      startedFor = null;
      torrentFor = src;
    }
    if (lookingUp === src) return;
    lookingUp = src;
    void (async () => {
      const local = await torrentLocalPath<{ path: string; complete: boolean } | null>({ infoHash: ref.infoHash, index: ref.index },
      ).catch(() => null);
      lookingUp = null;
      // Still the same video, and not a song, its tracks read meanwhile?
      if (!local || player.filePath !== src || soundOnly(player)) return;

      if (local.complete) {
        startedFor = src;
        partialPath = null;
        resetThumbCache();
        startStoryboard(local.path, player.duration);
        return;
      }

      // Not finished, so no background grid pass: it would decode straight through a hole into black frames. Single
      // frames are fine where the data is (`positionBuffered`).
      if (partialPath !== local.path) {
        partialPath = local.path;
        thumbPath = local.path;
        thumbs.available = true;
        thumbs.partial = true;
      }
    })();
    return;
  }

  startedFor = src;
  partialPath = null;
  resetThumbCache();
  startStoryboard(src, player.duration);
}

/// What the thumbnail service is working on: for a torrent the file on disk behind the loopback URL.
let thumbPath: string | null = null;
/// The torrent the previews were last cleared for.
let torrentFor: string | null = null;
/// A `torrent_local_path` round trip is in flight for this source.
let lookingUp: string | null = null;
/// The on-disk file of a torrent that is still downloading.
let partialPath: string | null = null;

/// A link (`thumbs.stream`). Not where this host has no core, and not for a live stream, which has no duration to
/// place a cursor on.
function startStream(src: string) {
  if (!hasPreviewCore()) return;
  startedFor = src;
  resetThumbCache();
  // By the clock: the page may be loaded again beside the same host.
  opening = Math.max(opening + 1, Date.now());
  thumbPath = src;
  thumbs.available = true;
  thumbs.stream = true;
  clearInterval(streamTimer);
  streamTimer = setInterval(streamTick, STREAM_TICK_MS);
}

/// mpv has loaded a file: the open link once more, if that is what it was. Its address may hold another film by
/// now, and mpv says nothing of a path that has not changed.
export function thumbsFileLoaded() {
  if (thumbs.stream && startedFor !== null && startedFor === player.filePath) startStream(startedFor);
}

/// Which opening of a link this is, for the host.
let opening = 0;
/// The cells there are of the open link (`streamCells`), and the step between them.
let streamHave = new Set<number>();
let streamStep = 0;
let streamTimer: ReturnType<typeof setInterval> | undefined;
/// Where the host was last asked, and how many times in a row that brought nothing with nothing more to come: a
/// paused film whose cells are all made stops asking.
let streamAsked = '';
let streamIdle = 0;
/// More than one: a pass ends behind the answer that began it.
const STREAM_IDLE_MOST = 3;
/// How often the host is asked for a link's cells, which is also what has it make more.
const STREAM_TICK_MS = 2000;

function streamTick() {
  const path = thumbPath;
  // A television plays it, and nobody hovers here.
  if (!thumbs.stream || !path || suspended) return;
  const over = `${Math.round(player.timePos)} ${Math.round(player.cacheTime ?? 0)}`;
  if (over !== streamAsked) streamIdle = 0;
  else if (streamIdle >= STREAM_IDLE_MOST) return;
  streamAsked = over;
  const had = streamHave.size;
  const got = streamCells({ path, duration: player.duration, opening });
  if (!got) return;
  streamStep = got.step;
  streamHave = new Set(got.cells);
  // A link the preview core refused still has these.
  if (streamHave.size > 0) thumbs.available = true;
  streamIdle = streamHave.size === had && !got.more ? streamIdle + 1 : 0;
  // The cursor rests where no frame came, and there is one now.
  const pos = thumbs.missed ? (hoverAt?.() ?? null) : null;
  if (pos !== null && streamCovered(pos)) {
    thumbs.missed = false;
    void issueThumb(pos, false);
  }
}

/// Whether the grid cell of `pos` is there, for a link: the host's own rounding (thumbs.rs `bucket_for`).
function streamCovered(pos: number): boolean {
  if (streamStep <= 0) return false;
  const last = Math.max(1, Math.ceil(player.duration / streamStep)) - 1;
  return streamHave.has(Math.min(last, Math.floor(Math.max(0, pos) / streamStep + 0.5)));
}

/// The storyboard asked for last, until `dropStoryboard` takes it: settled once the service has it.
let storyboard: Promise<void> | null = null;

/// The open file turned out to have no picture (audio-screen.svelte.ts). The service is stopped only once it has
/// begun, and only while nothing newer was started.
export function dropStoryboard() {
  resetThumbCache();
  // Nothing is started any more: the same film opened again, or a picture found later, starts anew.
  startedFor = null;
  const begun = storyboard;
  void begun?.then(() => {
    if (storyboard !== begun) return;
    storyboard = null;
    return thumbStop();
  }).catch(() => {});
}

function startStoryboard(path: string, duration: number) {
  thumbPath = path;
  thumbs.available = true;
  thumbs.partial = false;
  storyboard = thumbStart({ path, duration }).catch((e) => {
    thumbs.available = false;
    console.warn('thumb_start failed:', e);
  });
}

/// The file the A–B filmstrip takes its frames from (`filmstrip.svelte.ts`): the one the previews are of.
export function stripSource(): string | null {
  return thumbPath;
}

/// Whether the storyboard has, or can make, its cell for `pos`.
export function gridAnswers(pos: number): boolean {
  if (thumbs.partial) return false;
  return !thumbs.stream || streamCovered(pos);
}

export function requestThumb(pos: number, hoverTime: () => number | null) {
  if (!thumbPath) return;
  hoverAt = hoverTime;
  // Armed from the pointer move, NOT from every request: the throttle below re-enters up to 85 ms later.
  clearTimeout(settleTimer);
  if (thumbs.live !== null && Math.abs(thumbs.live - pos) > 1e-6) {
    // Where the host draws the cells too, its layer keeps the exact frame until the next cell is there (`HELD`): an
    // element taken away and given back in one go can leave the layer hidden under an empty outline.
    if (thumbPath && !thumbs.partial && thumbLayered(thumbPath)) thumbs.cell ??= HELD;
    thumbs.live = null;
  }
  // Another place may well answer.
  thumbs.missed = false;
  if (exactWanted(pos)) settleTimer = setTimeout(fireExactThumb, SETTLE_MS);
  // No grid exists for a file that is still downloading, nor for a link past what playback has loaded.
  if (thumbs.partial) return;
  if (thumbs.stream && !streamCovered(pos)) return leaveCells();
  pumpGridThumb(pos, hoverTime);
}

/// The cursor of a link has left the stretch that has cells: the last one shown, or on its way, is not this place's.
function leaveCells() {
  clearTimeout(trailing);
  // Not an exact frame on its way: that is dropped by its own place.
  if (thumbs.src === null && thumbs.cell === null && reqSeq !== gridSeq) return;
  reqSeq++;
  loaderOff();
  thumbs.src = null;
  thumbs.cell = null;
}

/// Grid frames while the cursor moves: throttled with a trailing call, or the preview sticks on the second-to-last
/// frame.
function pumpGridThumb(pos: number, hoverTime: () => number | null) {
  const since = performance.now() - throttledAt;
  if (since < 80) {
    clearTimeout(trailing);
    trailing = setTimeout(() => {
      const t = hoverTime();
      if (t !== null) pumpGridThumb(t, hoverTime);
    }, 85 - since);
    return;
  }
  throttledAt = performance.now();
  void issueThumb(pos, false);
}

/// The cursor stopped — fetch the frame at exactly where it rests.
function fireExactThumb() {
  const t = hoverAt?.() ?? null;
  // For where the cursor is now: one that waited for another place may have come to a cell.
  if (t === null) return;
  if (!exactWanted(t)) {
    // That cell may have been made while the cursor was already here, which asked for none.
    if (thumbs.stream && thumbs.src === null && thumbs.cell === null) void issueThumb(t, false);
    return;
  }
  // Re-resting on the same spot must not re-decode a GOP. It has to be the frame ON SCREEN: leaving and returning
  // to the same pixel is common, and by then the grid frame is what is displayed.
  if (exactShownAt !== null && Math.abs(exactShownAt - t) < 1e-6 && thumbs.src === exactShownSrc)
    return;
  if (thumbs.live !== null && Math.abs(thumbs.live - t) < 1e-6) return;
  if (exactInFlight) {
    exactPending = true;
    return;
  }
  // The pending grid request is for this same position and could land last, over the exact frame.
  clearTimeout(trailing);
  exactInFlight = true;
  void issueExact(t).finally(() => {
    exactInFlight = false;
    if (exactPending) {
      exactPending = false;
      fireExactThumb();
    }
  });
}

/// The px the preview core draws at, before the pixel ratio: the popup's picture at its widest (184 CSS px less the
/// outline).
const LIVE_W = 180;

/// A file the preview core refused: asked once, then left to the frame service. A failure of one rest
/// (`isTransient`) leaves the file to the core.
let liveRefused: string | null = null;

/// The frame under a resting cursor: from the host's preview core, else from the frame service. Not from the core
/// for a file still downloading: it would decode the holes.
///
/// In Auto the frame service is not asked in the core's place: its exact frame is software decoding nobody measured
/// on this machine (up to 1.9 s on 4K60 VP9). The popup then keeps the storyboard's frame.
async function issueExact(pos: number) {
  const path = thumbPath;
  const fallback = () => (thumbs.mode === 'always' || thumbs.partial ? issueThumb(pos, true) : undefined);
  if (!path || thumbs.partial) return issueThumb(pos, true);
  if (!hasPreviewCore() || liveRefused === path) {
    if (thumbs.stream && !streamCovered(pos)) thumbs.missed = true;
    return fallback();
  }
  const seq = ++reqSeq;
  const asked = opening;
  // A link has no grid frame on screen while its first frame comes over the network.
  if (thumbs.stream) {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  try {
    await askPreview(path, pos, seq);
  } catch (e) {
    // Nor for the same address opened again: that one has not failed.
    if (thumbPath !== path || (thumbs.stream && opening !== asked)) return;
    if (seq === reqSeq) loaderOff();
    if (thumbs.stream) {
      if (!isTransient(e)) liveRefused = path;
      console.warn(isTransient(e) ? 'preview core, this rest:' : 'preview core, link:', e);
      // The cell of this place stays, where there is one. A link the core cannot open at all, with no cells, gets
      // no frame.
      thumbs.available = isTransient(e) || streamHave.size > 0;
      if (seq !== reqSeq || hoverAt?.() !== pos) return;
      if (streamCovered(pos)) return issueThumb(pos, false);
      thumbs.missed = true;
      return;
    }
    if (isAutoOff(e)) autoOff = path;
    else if (isTransient(e)) console.warn('preview core, this rest:', e);
    else {
      liveRefused = path;
      console.warn('preview core:', e);
    }
    if (thumbs.mode === 'always') return fallback();
    // This request took the place of the cell still on its way for the same rest (`reqSeq`): ask for it again, or
    // the first rest on a file shows nothing at all.
    if (seq === reqSeq && hoverAt?.() === pos) return issueThumb(pos, false);
    return;
  }
  // The layer keeps this frame unseen, and the next rest asks again.
  if (seq !== reqSeq || thumbPath !== path) return;
  loaderOff();
  if (hoverAt?.() !== pos) return;
  thumbs.live = pos;
}

/// The preview core's frame at `pos`, asked as request `seq`. A link is asked twice while the cursor stays: its
/// server drops a request now and then, and the first answer of one just opened is often late.
async function askPreview(path: string, pos: number, seq: number) {
  const once = () => {
    previewAsked(seq, true);
    // `source` is what playback opened, by which the host knows the file's kind.
    return previewFrame({
      path,
      source: player.filePath ?? path,
      pos,
      width: LIVE_W * Math.max(1, window.devicePixelRatio || 1),
      always: thumbs.mode === 'always' || thumbs.stream,
      limitMs: thumbs.limitMs,
    });
  };
  try {
    return await once();
  } catch (e) {
    if (!thumbs.stream || !isTransient(e) || seq !== reqSeq || thumbPath !== path || hoverAt?.() !== pos) throw e;
    return once();
  }
}

async function issueThumb(pos: number, exact: boolean) {
  // Never the frame service for a link's exact frame: that would be the stream pulled a second time.
  if (!thumbPath || (thumbs.stream && (exact || !streamCovered(pos)))) return;
  // Decoding outside a downloaded stretch reads zeros and yields a black frame that looks like a real one. The gate
  // is here so no caller can skip it.
  if (thumbs.partial && !positionBuffered(pos / Math.max(1e-9, player.duration))) {
    thumbs.src = null;
    return;
  }
  if (!thumbs.partial && thumbLayered(thumbPath)) return issueCell(thumbPath, pos, exact);
  thumbs.cell = null;
  return issueJpeg(pos, exact);
}

/// `thumbs.cell` while the host's layer still shows the exact frame the cursor has just left.
const HELD = -1;

/// The part of the full frame the popup's box shows, as fractions of it: the picture inside a crop.
function cropFraction(): [number, number, number, number] {
  const r = parseRect(player.videoCrop);
  const f = crop.full;
  if (!r || !f || f.w <= 0 || f.h <= 0) return [0, 0, 1, 1];
  return [r.x / f.w, r.y / f.h, r.w / f.w, r.h / f.h];
}

/// The frame `issueJpeg` would show, drawn by the host as an HDR picture on its preview layer. The host keeps the
/// newest request's picture (`seq`), so a late answer is never drawn over a newer one. A failure falls back to the
/// JPEG.
async function issueCell(path: string, pos: number, exact: boolean) {
  const seq = ++reqSeq;
  if (!exact) {
    gridSeq = seq;
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  previewAsked(seq, exact);
  try {
    const key = await thumbShow({ path, pos, exact, seq, crop: cropFraction() });
    if (seq !== reqSeq || thumbPath !== path) return;
    loaderOff();
    if (exact) thumbs.live = pos;
    else thumbs.cell = key;
  } catch (e) {
    if (seq !== reqSeq || thumbPath !== path) return;
    loaderOff();
    console.warn('thumb_show failed:', e);
    thumbs.cell = null;
    return issueJpeg(pos, exact);
  }
}

async function issueJpeg(pos: number, exact: boolean) {
  const path = thumbPath;
  if (!path) return;
  const seq = ++reqSeq;
  // Only the grid request may raise the spinner: an exact one has a grid frame already on screen.
  if (!exact) {
    gridSeq = seq;
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => {
      if (seq === reqSeq) thumbs.loading = true;
    }, LOADER_DELAY_MS);
  }
  try {
    const buf = await thumbGet({ path, pos, exact });
    // Past this guard nothing else is coming to lower the spinner: every exit below has to.
    if (seq !== reqSeq) return;
    if (buf.byteLength <= 8) {
      loaderOff();
      return;
    }
    // Cell index for a grid frame, PTS for an exact one.
    const key = new DataView(buf).getFloat64(0, true);
    const store = exact ? exactCache : cache;
    let url = store.get(key);
    if (url) {
      // Move to the end: pruning drops the oldest entry, and would revoke the URL out from under the <img>.
      if (exact) {
        store.delete(key);
        store.set(key, url);
      }
    } else {
      url = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
      store.set(key, url);
      if (exact) pruneExactCache();
    }
    // A refined frame is often a different scene, and a hard cut reads as a glitch: it fades in over the frame it
    // replaces, which stays underneath until the fade is over. Grid frames get no fade: they track a moving cursor.
    clearTimeout(fadeTimer);
    if (exact && thumbs.src && thumbs.src !== url && thumbs.base) {
      thumbs.fading = url;
      fadeTimer = setTimeout(() => {
        thumbs.fading = null;
        if (loaded === thumbs.src) thumbs.base = loaded;
      }, FADE_HOLD_MS);
    } else {
      thumbs.fading = null;
    }
    thumbs.src = url;
    if (!thumbs.kept.includes(url)) thumbs.kept.push(url);
    trim(KEPT_OPEN);
    loaderOff();
    if (exact) {
      exactShownAt = pos;
      exactShownSrc = url;
    }
  } catch (e) {
    if (seq === reqSeq) loaderOff();
    // The tooltip shows only the time.
    console.warn('thumb_get failed:', e);
  }
}

/// 320px frames, decoded (about 230 KB each): what stays between two hovers, and the most one hover may gather.
const KEPT_CLOSED = 24;
const KEPT_OPEN = 120;
/// `load` says the source can be read, not that it has been painted: the decode follows within two painted frames.
/// The frame underneath stays this many past `load`.
const FLOOR_FRAMES = 4;

/// The newest frame whose <img> has loaded.
let loaded: string | null = null;

function trim(max: number) {
  for (let i = 0; thumbs.kept.length > max && i < thumbs.kept.length; ) {
    const old = thumbs.kept[i];
    if (old === thumbs.src || old === thumbs.base) i++;
    else thumbs.kept.splice(i, 1);
  }
}

/// The preview's <img> for `url` has loaded. Only the newest frame takes the floor.
export function thumbLoaded(url: string) {
  loaded = url;
  let frames = 0;
  const held = () => {
    if (frames++ < FLOOR_FRAMES) return void requestAnimationFrame(held);
    // A frame that is fading in takes the floor when its fade ends.
    if (url === thumbs.src && url !== thumbs.fading) thumbs.base = url;
  };
  held();
}

/// The popup closed: the time to give frames back, with none of them on screen.
export function thumbsClosed() {
  // A request still on its way must raise nothing over the next hover.
  loaderOff();
  thumbs.live = null;
  thumbs.cell = null;
  thumbs.missed = false;
  trim(KEPT_CLOSED);
}

/// Oldest first: Map preserves insertion order, and the entry on screen was inserted last.
function pruneExactCache() {
  while (exactCache.size > EXACT_CACHE_MAX) {
    const oldest = exactCache.keys().next();
    if (oldest.done) return;
    URL.revokeObjectURL(exactCache.get(oldest.value)!);
    exactCache.delete(oldest.value);
  }
}

/**
 * The preview handed to somebody who draws it themselves: one still for every position (onboarding's demo).
 *
 * **The service is cut off whole, not just left unasked**: `thumbPath` outlives the file it was set for, and a
 * hover over the demo would fetch the last film's frame. `startedFor` is forgotten too, so the same film opened
 * again gets its storyboard.
 */
export function stageThumbs(frame: string) {
  cutThumbService();
  thumbs.kept = [frame];
  thumbs.src = frame;
  thumbs.base = frame;
  thumbs.available = true;
}

export function unstageThumbs() {
  cutThumbService();
}

function cutThumbService() {
  resetThumbCache();
  startedFor = null;
  lookingUp = null;
  hoverAt = null;
}

export function resetThumbCache() {
  // An answer still on its way is of the file that is gone.
  reqSeq++;
  if (thumbs.stream) streamCellsEnd(opening);
  // Left set, the popup would reserve its frame over a torrent whose data has not arrived.
  thumbs.available = false;
  thumbs.partial = false;
  thumbs.stream = false;
  thumbs.missed = false;
  clearInterval(streamTimer);
  streamTimer = undefined;
  streamHave = new Set();
  streamStep = 0;
  streamAsked = '';
  streamIdle = 0;
  thumbPath = null;
  partialPath = null;
  clearTimeout(settleTimer);
  clearTimeout(trailing);
  clearTimeout(fadeTimer);
  thumbs.fading = null;
  loaded = null;
  thumbs.base = null;
  thumbs.kept = [];
  loaderOff();
  for (const url of cache.values()) URL.revokeObjectURL(url);
  for (const url of exactCache.values()) URL.revokeObjectURL(url);
  cache.clear();
  exactCache.clear();
  exactShownAt = null;
  exactShownSrc = null;
  exactPending = false;
  thumbs.src = null;
  thumbs.live = null;
  thumbs.cell = null;
  liveRefused = null;
  autoOff = null;
}
