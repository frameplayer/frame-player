/**
 * The upscaler's arithmetic, apart from mpv so that it can be tested.
 *
 * **Whether a shader runs is its own decision, made on every frame** by each pass's `//!WHEN` line, so a picture
 * drawn at its own size or smaller costs nothing. What that line compares is not what the names suggest:
 * `LUMA`/`MAIN` is the **whole decoded plane** (`video-crop` does not change it), `OUTPUT` the **part of the
 * picture inside the window** (`video-zoom` does not grow it), **per axis in the frame's own orientation**, and
 * both must clear.
 */

/// What enlarges the picture: nothing, a shader of ours, or the system's own video upscaler (`SystemUpscalers`).
export type UpscaleMode = 'off' | 'video' | 'anime' | 'rtx' | 'intel' | 'apple';

/// A mode the system carries out: the graphics driver through mpv's `d3d11vpp` filter on Windows, VideoToolbox
/// through a filter of our own libmpv (`vtsuperres`) on macOS.
export type SystemMode = 'rtx' | 'intel' | 'apple';

/// Which network `anime` runs: the light one that reconstructs lines, the generative one that draws detail in, or
/// AnimeJaNai, a network the host runs (neural.svelte.ts). One preference for the whole player, not a record per
/// file.
export type AnimeModel = 'fast' | 'detail' | 'neural';

export type ShaderMode = 'video' | 'anime' | 'animeDetail';

/// The models this player offers: `neural` only where the host can run it.
export function animeModels(neural: boolean): AnimeModel[] {
  return ['fast', 'detail', ...(neural ? (['neural'] as const) : [])];
}

/**
 * What the driver of the adapter the picture is drawn on accepts, asked of the host once (`systemUpscalers`).
 * Whether the display is in HDR now is another question. On macOS: Apple silicon, macOS 26, and a libmpv that
 * carries our filter.
 */
export interface SystemUpscalers {
  rtx: boolean;
  rtxHdr: boolean;
  intel: boolean;
  apple: boolean;
  /// The largest source VideoToolbox's scaler takes, as the system says (960x960 on macOS 26).
  appleMax: { w: number; h: number } | null;
}

export const NO_SYSTEM_UPSCALERS: SystemUpscalers = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };

/// The modes this machine offers, in the order the panel and the hotkey walk them.
export function offeredModes(caps: SystemUpscalers): UpscaleMode[] {
  return ['off', 'video', 'anime', ...(caps.rtx ? (['rtx'] as const) : []), ...(caps.intel ? (['intel'] as const) : []), ...(caps.apple ? (['apple'] as const) : [])];
}

export function isSystemMode(mode: UpscaleMode): mode is SystemMode {
  return mode === 'rtx' || mode === 'intel' || mode === 'apple';
}

/**
 * A stored record as a mode, or null for none. An older record may hold `strong`, the generative network as a mode
 * of its own.
 */
export function storedMode(value: unknown): UpscaleMode | null {
  if (value === 'strong') return 'anime';
  return value === 'off' || value === 'video' || value === 'anime' || value === 'rtx' || value === 'intel' || value === 'apple' ? value : null;
}

/// The mode in force here for a mode that was chosen: a record that names a system upscaler this machine does not
/// have plays with nothing. The record is left as it is.
export function modeInForce(mode: UpscaleMode, caps: SystemUpscalers): UpscaleMode {
  return isSystemMode(mode) && !caps[mode] ? 'off' : mode;
}

/**
 * The shader for each network and the factor its `//!WHEN` lines demand, copied from the files in
 * `src-skathi/shaders/`.
 *
 * GPU time per frame on an M3 Max into 3400×2000, for a 720p and a 1080p source: 2.3 / 2.9 ms without a shader;
 * ArtCNN C4F16 DS 7.2 / 8.5; Anime4K CNN M 3.9 / 6.4; Anime4K GAN x2 M 9.9 / 20.7. The heavier members of each
 * family are past a 24 fps frame there.
 *
 * `animeDetail` invents texture rather than reconstructing edges: faces pick up artifacts, and it differs from
 * frame to frame.
 */
export const UPSCALE_SHADERS: Record<ShaderMode, { file: string; threshold: number }> = {
  video: { file: 'ArtCNN_C4F16_DS.glsl', threshold: 1.3 },
  anime: { file: 'Anime4K_Upscale_CNN_x2_M.glsl', threshold: 1.2 },
  animeDetail: { file: 'Anime4K_Upscale_GAN_x2_M.glsl', threshold: 1.2 },
};

/**
 * The largest source the generative model runs on, by its long and its short side; above it `anime` runs its light
 * model. The cost follows the source's pixels.
 */
export const DETAIL_MAX = { long: 1280, short: 720 };

/**
 * The shader a mode puts in for this source, or null for none. A source not measured yet (`w`/`h` zero) takes the
 * model as asked.
 */
export function shaderFor(mode: UpscaleMode, model: AnimeModel, plane: { w: number; h: number }): ShaderMode | null {
  if (mode === 'video') return 'video';
  if (mode !== 'anime') return null;
  if (model !== 'detail') return 'anime';
  const long = Math.max(plane.w, plane.h);
  const short = Math.min(plane.w, plane.h);
  return long > DETAIL_MAX.long || short > DETAIL_MAX.short ? 'anime' : 'animeDetail';
}

/**
 * The shader to put in mpv's list now. The generative model waits for the decoded size, or two networks would be
 * compiled for one file.
 */
export function shaderToSend(mode: UpscaleMode, model: AnimeModel, plane: { w: number; h: number }): ShaderMode | null {
  if (mode === 'anime' && model === 'detail' && (plane.w <= 0 || plane.h <= 0)) return null;
  return shaderFor(mode, model, plane);
}

/**
 * The grain filter that follows a driver upscaler, which sharpens grain along with everything else: non-local
 * means, as a shader, so it runs on the enlarged picture. *Before* the upscaler it is worse: the driver draws new
 * texture from what noise is left.
 */
export const DENOISE_SHADER = 'nlmeans.glsl';

/**
 * The same filter for a picture that arrives as RGB, which RTX Video HDR hands over: it has no luma and chroma
 * planes for `nlmeans.glsl` to hook, which would load and never run. This copy differs only in its hooks.
 */
export const DENOISE_SHADER_RGB = 'nlmeans-rgb.glsl';

/**
 * Whether the grain filter goes in. Never without a driver upscaler really enlarging the picture: one that nothing
 * sharpened turns to plastic.
 */
export function denoiseWanted(on: boolean, mode: UpscaleMode, systemScale: number | null, rtxApplied: boolean | null): boolean {
  if (!on || systemScale === null) return false;
  if (mode === 'rtx') return rtxApplied !== false;
  return mode === 'intel';
}

/// The files of mpv's shader list, in order: the upscaler's network, or the grain filter (`rgb` for what the HDR
/// conversion hands over).
export function shaderFiles(shader: ShaderMode | null, denoise: 'yuv' | 'rgb' | null): string[] {
  const files: string[] = [];
  if (shader) files.push(UPSCALE_SHADERS[shader].file);
  // The filter still hands over NV12 when the driver refuses the conversion: both files then, hooked on different
  // planes, so exactly one runs.
  if (denoise === 'rgb') files.push(DENOISE_SHADER_RGB);
  if (denoise) files.push(DENOISE_SHADER);
  return files;
}

/**
 * Whether VideoToolbox's scaler takes this source: null while the decoder has not said, false for one that is
 * larger than the system's limit or HDR. The low-latency scaler is the only one fast enough to play (2-3.5 ms a
 * frame; the full one is 156-590).
 */
export function appleFits(
  caps: SystemUpscalers,
  plane: { w: number; h: number },
  transfer: string | null,
): boolean | null {
  if (!caps.apple || !caps.appleMax) return false;
  if (isHdrTransfer(transfer)) return false;
  if (plane.w <= 0 || plane.h <= 0) return null;
  return plane.w <= caps.appleMax.w && plane.h <= caps.appleMax.h;
}

/**
 * The largest source AnimeJaNai is given, the host's own limit (`pack::for_size` in `src-skathi/neural`): past
 * 1080p no machine measured keeps up. Null while the size is not known.
 */
export function neuralFits(plane: { w: number; h: number }, transfer: string | null): 'ok' | 'hdr' | 'size' | null {
  if (isHdrTransfer(transfer)) return 'hdr';
  if (plane.w <= 0 || plane.h <= 0) return null;
  return plane.w >= 64 && plane.h >= 64 && plane.w <= 2048 && plane.h <= 2048 && plane.w * plane.h <= 1920 * 1200 ? 'ok' : 'size';
}

/// The filter AnimeJaNai is behind, under a label of its own: the SDR-to-HDR conversion may follow it.
export const NEURAL_LABEL = 'fpneural';
export const NEURAL_FILTER = `@${NEURAL_LABEL}:fphost`;

/**
 * Whether the picture is drawn enough larger than it was decoded for the network to be worth its power. Two bounds,
 * so that a window at the edge does not switch the picture's size back and forth.
 */
export function neuralWanted(was: boolean, ratio: { x: number; y: number } | null): boolean {
  if (!ratio) return was;
  return Math.min(ratio.x, ratio.y) > (was ? 1.1 : 1.2);
}

/// The label our `d3d11vpp` instance carries, so that no filter of the viewer's is touched.
export const VPP_LABEL = 'fpvpp';

/// The smallest enlargement a driver upscaler is put in for, and the largest picture it is asked to make.
export const VPP_MIN_SCALE = 1.25;
export const VPP_MAX_OUTPUT = { w: 3840, h: 2160 };

/**
 * The factor `d3d11vpp` enlarges the frame by, or null when the filter should stay out. Fitted to the **display**,
 * not to the window: changing `scale` rebuilds the chain (40-90 ms and a dropped frame).
 */
export function vppScale(
  plane: { w: number; h: number },
  rotate: number,
  display: { w: number; h: number },
): number | null {
  const turned = ((rotate % 180) + 180) % 180 === 90;
  const pw = turned ? plane.h : plane.w;
  const ph = turned ? plane.w : plane.h;
  if (pw <= 0 || ph <= 0 || display.w <= 0 || display.h <= 0) return null;
  const w = Math.min(display.w, VPP_MAX_OUTPUT.w);
  const h = Math.min(display.h, VPP_MAX_OUTPUT.h);
  const s = Math.floor(Math.min(w / pw, h / ph) * 100) / 100;
  return s >= VPP_MIN_SCALE ? s : null;
}

/**
 * The sources RTX Video Super Resolution engages on (measured on an RTX 5080, driver 610). Outside it the driver
 * accepts the request and scales plainly. Null before the decoder has said the size.
 */
export const RTX_SOURCE = { minH: 320, maxH: 1440, maxW: 2560 };

export function rtxTakes(plane: { w: number; h: number }): boolean | null {
  if (plane.w <= 0 || plane.h <= 0) return null;
  return plane.h >= RTX_SOURCE.minH && plane.h <= RTX_SOURCE.maxH && plane.w <= RTX_SOURCE.maxW;
}

/// PQ and HLG: the picture is HDR as it comes from the file.
export function isHdrTransfer(transfer: string | null): boolean {
  return transfer === 'pq' || transfer === 'hlg';
}

/**
 * The video-processor filter for a system upscaler and for RTX Video HDR, or null for neither. One instance carries
 * both: two would be two copies of every frame.
 *
 * Only SDR sources are upscaled, and no output format is named: without `format=x2bgr10` an HDR10 picture the
 * driver does not upscale comes out green, and with it an SDR picture comes out washed and violet while Windows HDR
 * is on.
 */
export function vppFilter(
  mode: UpscaleMode,
  hdr: boolean,
  scale: number | null,
  transfer: string | null,
  appleOn = true,
): string | null {
  // VideoToolbox's scaler is a filter of its own (`vtsuperres`, x2 by default), with no conversion to pair it with.
  if (mode === 'apple') return appleOn ? `@${VPP_LABEL}:vtsuperres` : null;
  const parts: string[] = [];
  if ((mode === 'rtx' || mode === 'intel') && scale && !isHdrTransfer(transfer)) {
    parts.push(`scale=${scale}`, `scaling-mode=${mode === 'rtx' ? 'nvidia' : 'intel'}`);
  }
  if (hdr) parts.push('nvidia-true-hdr');
  return parts.length ? `@${VPP_LABEL}:d3d11vpp=${parts.join(':')}` : null;
}

/// The label of the filter that goes in right after `@fpvpp` with RTX Video HDR and relabels the converted
/// picture's peak.
export const VPP_PEAK_LABEL = 'fpvppmax';

/// The driver's default, where the NVIDIA app's setting cannot be read.
export const RTX_HDR_DEFAULT_PEAK = 650;

/**
 * The filter that labels the converted picture with the driver's own peak, or null when `filter` does not convert.
 * mpv's `d3d11vpp` tags its output with a 1000-nit peak whatever the driver was set to, and on a dimmer display
 * would tone-map the whole picture down for highlights that are not there. `peak` is the setting as the host read
 * it.
 */
export function vppPeakFilter(filter: string | null, peak: number | null): string | null {
  if (!filter || !/[=:]nvidia-true-hdr(:|$)/.test(filter)) return null;
  const nits = peak !== null && Number.isFinite(peak) && peak >= 100 && peak <= 10000 ? Math.round(peak) : RTX_HDR_DEFAULT_PEAK;
  return `@${VPP_PEAK_LABEL}:format=max-luma=${nits}`;
}

/// Our filters as one `vf add` value; null for none.
export function vppChain(filter: string | null, peakFilter: string | null): string | null {
  return filter ? (peakFilter ? `${filter},${peakFilter}` : filter) : null;
}

/**
 * The `vf` commands that take mpv's list from our chain `prev` (undefined when unknown) to `next`. `add` with a
 * label replaces the filter that carries it in place, so a whole chain is one rebuild. The peak label leaves first:
 * with the conversion out it would label an SDR picture with an HDR peak. Removing a label that is not there is
 * harmless.
 */
export function vfCommands(prev: string | null | undefined, next: string | null): string[][] {
  const peakIn = (c: string | null | undefined) => c === undefined || (c !== null && c.includes(`@${VPP_PEAK_LABEL}:`));
  const out: string[][] = [];
  if (peakIn(prev) && !peakIn(next)) out.push(['remove', `@${VPP_PEAK_LABEL}`]);
  out.push(next ? ['add', next] : ['remove', `@${VPP_LABEL}`]);
  return out;
}

/**
 * Whether RTX Video HDR has anything to do. `transfer` is mpv's `video-params/gamma`, unknown until the first
 * frame: nothing is added before it is known.
 */
export function hdrConversionWanted(
  on: boolean,
  caps: SystemUpscalers,
  hdrOutput: boolean,
  transfer: string | null,
): boolean {
  if (!on || !caps.rtxHdr || !hdrOutput || !transfer) return false;
  return !isHdrTransfer(transfer);
}

/// `osd-dimensions/{w,h,ml,mr,mt,mb}`: the VO's surface in device pixels and the margins between it and the
/// picture, negative where it overflows.
export interface OsdBox {
  w: number;
  h: number;
  ml: number;
  mr: number;
  mt: number;
  mb: number;
}

/** How many times the picture is enlarged on each axis, the way the shaders measure it. */
export function upscaleRatio(
  osd: OsdBox,
  plane: { w: number; h: number },
  rotate: number,
): { x: number; y: number } | null {
  const w = osd.w - Math.max(0, osd.ml) - Math.max(0, osd.mr);
  const h = osd.h - Math.max(0, osd.mt) - Math.max(0, osd.mb);
  const turned = ((rotate % 180) + 180) % 180 === 90;
  const pw = turned ? plane.h : plane.w;
  const ph = turned ? plane.w : plane.h;
  if (w <= 0 || h <= 0 || pw <= 0 || ph <= 0) return null;
  return { x: w / pw, y: h / ph };
}

export function upscaleEngaged(mode: ShaderMode | null, ratio: { x: number; y: number } | null): boolean {
  if (!mode || !ratio) return false;
  const { threshold } = UPSCALE_SHADERS[mode];
  return ratio.x > threshold && ratio.y > threshold;
}

/// Where a mode is kept, narrowest first: this file, its playlist (the folder, the torrent, a plugin's `group`),
/// everything from the film's plugin.
export type UpscaleScope = 'file' | 'folder' | 'plugin';

/// What each scope holds for one source; null for no record.
export type UpscaleRecords = Record<UpscaleScope, UpscaleMode | null>;

/// What a file plays with: the narrowest record. A stored 'off' is a choice like any other and stops the search.
export function resolveUpscale(held: UpscaleRecords): { mode: UpscaleMode; scope: UpscaleScope; stored: boolean } {
  for (const scope of ['file', 'folder', 'plugin'] as const) {
    const mode = held[scope];
    if (mode) return { mode, scope, stored: true };
  }
  return { mode: 'off', scope: 'file', stored: false };
}

/**
 * What to write so that `mode` is in force at `scope`: the scope's own record, and the narrower ones cleared, which
 * would win over it. 'off' is kept only when a wider scope would otherwise turn something on.
 */
export function upscaleWrites(scope: UpscaleScope, mode: UpscaleMode, held: UpscaleRecords): Partial<UpscaleRecords> {
  const wider = scope === 'file' ? (held.folder ?? held.plugin) : scope === 'folder' ? held.plugin : null;
  const own = mode === 'off' && (wider ?? 'off') === 'off' ? null : mode;
  if (scope === 'file') return { file: own };
  if (scope === 'folder') return { file: null, folder: own };
  return { file: null, folder: null, plugin: own };
}

/// The next mode for the hotkey among those this machine offers, wrapping round to off.
export function nextUpscale(mode: UpscaleMode, offered: readonly UpscaleMode[]): UpscaleMode {
  const i = offered.indexOf(mode);
  return i < 0 ? 'off' : offered[(i + 1) % offered.length];
}
