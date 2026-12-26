/**
 * The start screen's poster, taken from the picture playback shows: mpv's `screenshot-to-file …
 * video`, tone-mapped to SDR by mpv, which the host scales, refuses when degenerate
 * (`poster_usable`) and files under the history's source id (`poster_from_frame`). Without one,
 * `posterOf` decodes the file. Not a read-back of the presented texture: an HDR film's would need a
 * tone mapping of our own.
 *
 * A frame is taken when the file is closed from inside the player (`posterBeforeClose`) and on a
 * schedule (`PosterClock`), which covers a window closed or a quit. `async`, or playback drops
 * about a frame per shot; the command then answers before mpv has the frame, so every way out waits
 * for a whole JPEG (`posterFrameReady`).
 */

import { command, getProperty } from '$host/mpv';
import { discardPosterFrame, forgetPoster, posterFramePath, posterFrameReady, posterFromFrame, sweepPosterFrames } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';

import { onBeforeClose } from './before-close';
import { isDemoSource } from './demo.svelte';
import { isPluginRef, refIsGone, refOf } from './plugins/sources';
import { history, historyClears, isPrivatePath, linkPostersOn, onPosterForgotten, posterRenewed, positionKept } from './history.svelte';
import { PosterClock } from './frame-poster-plan';
import { playback } from './playback.svelte';
import { isNetworkSource, player } from './player.svelte';
import { parseTorrentUrl, sourceId } from './source';

/// The longest a close waits for its frame: a 4K frame's JPEG takes about a tenth of a second. Past
/// it the schedule's last frame stands.
const CLOSE_WAIT_MS = 700;

/// The file being watched, and its schedule.
let current: string | null = null;
let clock = new PosterClock();
/// Where a torrent's frame is filed from: its file on this disk, looked up once per file (the
/// stream server may be gone by the close).
let torrentFile: { of: string; path: string | null } | null = null;
/// The capture in flight, which the close waits for rather than starting a second: until mpv has
/// the frame (`grabbed`) when it is the closing one, until it is filed (`done`) when it is not.
type Busy = { done: Promise<void>; grabbed: Promise<void> };
let busy: Busy | null = null;
/// What the capture in flight is taking.
let capturing: { path: string; pos: number } | null = null;

// The history deleted this file's poster (a seek back before the start floor, a finish).
onPosterForgotten((id) => {
  if (current && sourceId(current) === id) clock = new PosterClock();
});

/// Once at start. The sweep is of frames that a run ended mid-capture left in the cache.
export function initFramePosters() {
  void sweepPosterFrames().catch(() => {});
  onBeforeClose(posterBeforeClose);
}

/// What a frame of `path` is filed under as its source, or null when none is to be taken. A
/// torrent's local file is null until looked up.
function posterSource(path: string): string | null {
  if (isDemoSource(path)) return null;
  // A plugin's film is filed under its reference, never its address, which is private, and behind
  // the links' switch: it came over the network.
  const ref = refOf(path);
  if (ref) return history.prefs.enabled && linkPostersOn() && !refIsGone(ref) ? ref : null;
  if (isPrivatePath(path)) return null;
  if (parseTorrentUrl(path)) {
    const local = torrentFile?.of === path ? torrentFile.path : null;
    return local && !isPrivatePath(local) ? local : null;
  }
  if (isNetworkSource(path)) return linkPostersOn() ? path : null;
  return path;
}

function showsVideo(): boolean {
  return player.duration > 0 && player.videoW > 0 && !playback.session;
}

function follow(path: string | null) {
  if (path === current) return;
  current = path;
  clock = new PosterClock();
  torrentFile = null;
  const ref = path ? parseTorrentUrl(path) : null;
  if (!path || !ref) return;
  torrentFile = { of: path, path: null };
  void torrentLocalPath<{ path: string } | null>(ref)
    .then((local) => {
      if (torrentFile?.of === path) torrentFile.path = local?.path ?? null;
    })
    .catch(() => {});
}

/// Once a second, beside the position bookkeeping.
export function tickFramePoster() {
  const path = player.filePath;
  follow(path);
  if (!path || !posterSource(path) || !showsVideo() || busy) return;
  start((grabbed) => step(path, clock, grabbed));
}

/// Runs a capture as `busy`. `grabbed` is called once mpv has the frame, or there will be none: all
/// a close has to wait for.
function start(run: (grabbed: () => void) => Promise<void>): Promise<void> {
  let grabbed!: () => void;
  const was = new Promise<void>((done) => (grabbed = done));
  const done = run(grabbed).finally(() => {
    grabbed();
    if (busy?.done === done) busy = null;
  });
  busy = { done, grabbed: was };
  return was;
}

async function step(path: string, of: PosterClock, grabbed: () => void) {
  const pos = player.timePos;
  // Read rather than mirrored, once a second; a failed read counts as settled.
  const seeking = await getProperty('seeking', 'flag').catch(() => false);
  if (player.filePath !== path) return;
  if (!of.tick(player.paused, pos, !seeking && !player.stalled)) return;
  if (!positionKept(path, pos, player.duration)) return;
  await capture(path, pos, of, grabbed);
}

/**
 * The frame on screen, filed as the poster of the file about to be closed; awaited before `stop`,
 * `loadfile` or a playlist move, at most `CLOSE_WAIT_MS`.
 */
export async function posterBeforeClose(): Promise<void> {
  const path = player.filePath;
  if (!path) return;
  follow(path);
  const until = performance.now() + CLOSE_WAIT_MS;
  if (busy) {
    // A frame being taken here is the frame on screen: mpv having it is enough. Another place's or
    // another file's finishes first, and then this one is taken, in the same budget.
    if (capturing?.path === path && Math.abs(capturing.pos - player.timePos) < 1) {
      await within(busy.grabbed, until);
      return;
    }
    await within(busy.done, until);
    if (busy || player.filePath !== path) return;
  }
  if (!posterSource(path) || !showsVideo() || player.stalled) return;
  const pos = player.timePos;
  if (!clock.worthAtClose(pos) || !positionKept(path, pos, player.duration)) return;
  const seeking = await getProperty('seeking', 'flag').catch(() => false);
  if (seeking || player.filePath !== path || performance.now() >= until) return;
  // Another close waiter started a capture meanwhile: join it. The cast undoes the narrowing from
  // before the await.
  const other = busy as Busy | null;
  if (other) {
    await within(other.grabbed, until);
    return;
  }
  await within(start((grabbed) => capture(path, pos, clock, grabbed)), until);
}

/// `p`, or `until` (a `performance.now()` time), whichever comes first.
function within(p: Promise<void>, until: number): Promise<void> {
  return Promise.race([p, new Promise<void>((done) => setTimeout(done, Math.max(0, until - performance.now())))]);
}

async function capture(path: string, pos: number, of: PosterClock, grabbed: () => void) {
  let filed = false;
  const clearsAt = historyClears();
  capturing = { path, pos };
  try {
    const target = await posterFramePath(player.sourceTransfer === 'pq' || player.sourceTransfer === 'hlg');
    // `video`: the picture without subtitles or OSD. `async`: see the file's header.
    await command('async', ['screenshot-to-file', target, 'video']);
    // On every path, so nothing below deletes the file while mpv is still writing it.
    const ready = await posterFrameReady();
    // The close goes on while the host files the frame.
    grabbed();
    // Only now, with the grab behind us: had the file changed before it, the frame is another
    // source's; a switch may have gone off too.
    const source = posterSource(path);
    if (!ready || player.filePath !== path || !source) return;
    filed = true;
    const id = sourceId(path);
    const kept = await posterFromFrame({ id, source });
    // A switch turned off, a plugin removed or the history cleared while the host was filing it:
    // the purge has already run, and this picture is from before it.
    if (kept && (((isNetworkSource(source) || isPluginRef(source)) && !linkPostersOn()) || refIsGone(source) || historyClears() !== clearsAt)) {
      void forgetPoster({ id }).catch(() => {});
      return;
    }
    if (kept) {
      of.kept(pos);
      posterRenewed(id);
    } else {
      of.refused();
    }
  } catch (e) {
    console.warn('frame poster failed:', e);
  } finally {
    capturing = null;
    // `poster_from_frame` deletes the frame itself; on every other way out it would stay in the
    // cache.
    if (!filed) void discardPosterFrame().catch(() => {});
  }
}
