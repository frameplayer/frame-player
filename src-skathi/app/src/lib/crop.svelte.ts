/**
 * Removing the black bars baked into a picture: mpv's `video-crop`, by measuring the file or by
 * naming a shape.
 *
 * - **Auto measures the file, not the frame on screen** (`crop_detect`, crop.rs), so a night
 *   scene's dark edges are not taken for bars; a torrent only inside what is downloaded
 *   (`detectionTarget`), a plain stream not at all.
 * - **The mode is the playlist's, the rectangle is each file's own**: one copied from another file
 *   would cut picture off wherever they differ. Each file caches its rectangle (empty for "no bars
 *   here") under its mode.
 * - `video-crop` survives a `loadfile`, so every file gets its own value or none on `file-loaded`.
 * - `dwidth`/`dheight` follow the crop; the window's shape applies it itself (`decodedShape`).
 */

import { cropDetect } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';
import { getProperty } from '$host/mpv';

import { aspectRect, formatRect, objectPosition, parseRect, type Frame, type Rect } from './crop-geometry';
import { cropFor, cropModeFor, hasPlaylistScope, rememberCrop, rememberCropMode } from './history.svelte';
import { t } from './i18n.svelte';
import { latest } from './latest';
import { osdSeq, showOsd } from './osd.svelte';
import { isNetworkSource, player, setPicture } from './player.svelte';
import { parseTorrentUrl } from './source';
import { positionBuffered } from './torrent.svelte';

export const CROP_MODES = ['none', 'auto', '2.39', '1.85', '4:3'] as const;
export type CropMode = (typeof CROP_MODES)[number];

/// 2.39 and 1.85 are the theatrical ratios a film is letterboxed to; 4:3 is what a television
/// program is pillarboxed to.
const RATIOS: Record<Exclude<CropMode, 'none' | 'auto'>, number> = {
  '2.39': 2.39,
  '1.85': 1.85,
  '4:3': 4 / 3,
};

class CropState {
  mode = $state<CropMode>('none');
  /// The frame size the crop was measured against, for placing the preview.
  full = $state<{ w: number; h: number } | null>(null);
  /// Detections in flight. A count, not a flag: a second one can start before the first returns.
  inflight = $state(0);
  /// The file belongs to a playlist the mode is kept for (a link does not).
  playlist = $state(false);

  get busy(): boolean {
    return this.inflight > 0;
  }

  /// For the hover thumbnails, which are full frames with their bars.
  get objectPosition(): string {
    const r = parseRect(player.videoCrop);
    return r && this.full ? objectPosition(r, this.full) : '50% 50%';
  }
}

export const crop = new CropState();

/// A newer choice or a file change makes a detection moot.
const attempts = latest();

export function cropLabel(mode: CropMode): string {
  if (mode === 'none') return t('crop.none');
  if (mode === 'auto') return t('crop.auto');
  return mode;
}

/// A file on disk, or a torrent, whose pieces are a file on disk too.
export function canDetectCrop(): boolean {
  const path = player.filePath;
  return !!path && (!isNetworkSource(path) || !!parseTorrentUrl(path));
}

/// mpv reports the frame size after the first decoded frame, not on
/// `file-loaded`: poll for it this often, this many times.
const FRAME_WAIT_MS = 100;
const FRAME_WAIT_TRIES = 50;
/// "Auto" on a file that opens: wait this long first, then try this many times
/// in all, this far apart when a torrent has too little downloaded.
const AUTO_DELAY_MS = 1500;
const AUTO_RETRY_MS = 30_000;
const AUTO_RETRIES = 4;

/// How many points of the file the band search tries before picking its samples: fine enough to
/// find a band of a few percent.
const BAND_GRID = 200;
/// Samples asked for: the sidecar's own number for a whole file.
const BAND_SAMPLES = 8;

/**
 * What the sidecar should decode for this source. A torrent still arriving is sampled **only inside
 * what has been downloaded** (`positionBuffered`). Fewer scenes cost only confidence: `combine`
 * keeps the smallest bar per edge, so they can make it crop less, never more. `'early'`: too little
 * is down to sample three distinct points.
 */
async function detectionTarget(
  path: string,
): Promise<{ file: string; positions?: number[] } | 'early' | null> {
  if (!isNetworkSource(path)) return { file: path };
  const ref = parseTorrentUrl(path);
  if (!ref) return null;
  const local = await torrentLocalPath<{ path: string; complete: boolean } | null>({
    infoHash: ref.infoHash,
    index: ref.index,
  }).catch(() => null);
  if (!local) return null;
  if (local.complete) return { file: local.path };
  const duration = player.duration;
  if (!(duration > 0)) return 'early';
  const have: number[] = [];
  for (let i = 0; i < BAND_GRID; i++) {
    const f = 0.02 + (0.96 * i) / (BAND_GRID - 1);
    if (positionBuffered(f)) have.push(f);
  }
  if (have.length < 3) return 'early';
  const n = Math.min(BAND_SAMPLES, have.length);
  const picks = Array.from({ length: n }, (_, i) => have[Math.round((i * (have.length - 1)) / (n - 1))]);
  return { file: local.path, positions: picks.map((f) => f * duration) };
}

async function frameSize(): Promise<Frame | null> {
  const [w, h, par] = await Promise.all([
    getProperty('video-params/w', 'int64').catch(() => null),
    getProperty('video-params/h', 'int64').catch(() => null),
    getProperty('video-params/par', 'double').catch(() => null),
  ]);
  if (!w || !h) return null;
  return { w, h, par: par && par > 0 ? par : 1 };
}

/// mpv reports the frame size only once the first frame is decoded, after `file-loaded`.
async function waitFrame(run: { stale: boolean }): Promise<Frame | null> {
  for (let i = 0; i < FRAME_WAIT_TRIES; i++) {
    const frame = await frameSize();
    if (run.stale) return null;
    if (frame) return frame;
    await new Promise((r) => setTimeout(r, FRAME_WAIT_MS));
  }
  return null;
}

type Measured = { rect: Rect | null; frame: Frame } | 'early' | 'failed' | null;

/// The rectangle `mode` comes to on this file. Null when the answer no longer matters (a newer
/// attempt, or no frame to measure).
async function measure(path: string, mode: Exclude<CropMode, 'none'>, run: { stale: boolean }): Promise<Measured> {
  const frame = await waitFrame(run);
  if (!frame) return null;
  if (mode !== 'auto') {
    return { rect: aspectRect(frame, RATIOS[mode], player.aspectOverride, player.videoRotate), frame };
  }
  if (!canDetectCrop()) return 'failed';
  crop.inflight++;
  try {
    const target = await detectionTarget(path);
    if (target === 'early') return 'early';
    if (!target) return 'failed';
    const rect = await cropDetect({
      path: target.file,
      positions: target.positions ?? null,
    });
    return run.stale ? null : { rect, frame };
  } catch (e) {
    console.warn('[crop] detection failed:', e);
    return 'failed';
  } finally {
    crop.inflight--;
  }
}

/// Put `rect` in force for this file and cache it, "no bars here" as well (an empty rectangle): it
/// is not decoded again on every open.
function apply(path: string, mode: CropMode, rect: Rect | null, frame: Frame | null) {
  setPicture('video-crop', rect ? formatRect(rect) : '');
  crop.mode = mode;
  crop.full = rect && frame ? { w: frame.w, h: frame.h } : null;
  rememberCrop(
    path,
    mode === 'none' ? null : { mode, rect: rect ? formatRect(rect) : '', fw: frame?.w ?? 0, fh: frame?.h ?? 0 },
  );
}

/**
 * The viewer picked a mode: applied to this file at once and recorded for the playlist, whose other
 * files apply it to themselves when they open (`restoreCrop`).
 */
export async function setCrop(mode: CropMode) {
  const path = player.filePath;
  if (!path) return;
  const run = attempts.begin();
  rememberCropMode(path, mode);
  if (mode === 'none') {
    apply(path, 'none', null, null);
    showOsd(t('osd.crop'), { sub: cropLabel('none') });
    return;
  }
  let mine = -1;
  if (mode === 'auto') {
    // Sticky: the detection takes about a second on a 4K file.
    showOsd(t('osd.crop_detecting'), { sticky: true });
    mine = osdSeq();
  }
  const r = await measure(path, mode, run);
  if (run.stale || r === null) {
    // A sticky popup still standing is this attempt's, and nothing else is coming to replace it.
    if (mine >= 0 && osdSeq() === mine) showOsd(t('osd.crop'), { sub: t('crop.canceled') });
    return;
  }
  if (r === 'early' || r === 'failed') {
    // The mode stands, and this file tries again when reopened; only its answer is missing.
    setPicture('video-crop', '');
    crop.mode = mode;
    crop.full = null;
    showOsd(t('osd.crop'), { sub: t(r === 'early' ? 'crop.too_early' : 'crop.failed') });
    return;
  }
  apply(path, mode, r.rect, r.frame);
  showOsd(t('osd.crop'), {
    sub: r.rect ? cropLabel(mode) : t(mode === 'auto' ? 'crop.no_bars' : 'crop.already'),
  });
}

function validMode(m: string | null | undefined): CropMode | null {
  return m && (CROP_MODES as readonly string[]).includes(m) ? (m as CropMode) : null;
}

/**
 * Put this file's crop in force: the playlist's mode, applied to this file. Runs on `file-loaded`,
 * after `resetPicture`, and cancels anything still running for the file before. "Auto" starts a
 * moment later so its decode does not compete with the file's first frames; a torrent with too
 * little downloaded is tried again while it plays.
 */
export function restoreCrop() {
  const run = attempts.begin();
  crop.mode = 'none';
  crop.full = null;
  const path = player.filePath;
  if (!path) return;
  crop.playlist = hasPlaylistScope(path);
  const cached = cropFor(path);
  const mode = validMode(cropModeFor(path)) ?? validMode(cached?.mode) ?? 'none';
  if (mode === 'none') return;
  crop.mode = mode;
  if (cached && cached.mode === mode) {
    if (parseRect(cached.rect)) {
      setPicture('video-crop', cached.rect);
      crop.full = { w: cached.fw, h: cached.fh };
    }
    return;
  }
  void (async () => {
    for (let tries = 0; tries < AUTO_RETRIES; tries++) {
      const wait = mode === 'auto' ? (tries === 0 ? AUTO_DELAY_MS : AUTO_RETRY_MS) : 0;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (run.stale) return;
      const r = await measure(path, mode, run);
      if (run.stale || r === null || r === 'failed') return;
      if (r === 'early') continue;
      apply(path, mode, r.rect, r.frame);
      if (r.rect) showOsd(t('osd.crop'), { sub: cropLabel(mode) });
      return;
    }
  })();
}
