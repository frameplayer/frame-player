/**
 * How finely the demo's backdrop is drawn: the size and rate of the synthetic
 * source under it, which shader draws the sun, and that shader's options.
 * Pure: the demo asks, the host's `FPUI_ONBOARDING_SUN` may answer otherwise.
 */

import { graphPath } from './demo-audio';

export interface Sun {
  /// The synthetic source's size. A shader hooked on the source runs once per
  /// pixel of it; one hooked on the output ignores it.
  width: number;
  height: number;
  /// The source's frame rate: the backdrop's clock, and how often it is drawn.
  fps: number;
  /// The shader's file in the resources' `shaders/`, or an absolute path.
  shader: string;
  /// More options for the shader (`name=value,...`), after the demo's own.
  opts: string;
  /// A clip to play under the shader instead of the empty picture: a file in
  /// the resources' `shaders/`, or an absolute path; '' for none.
  clip: string;
}

export const SUN_SOURCE = 'onboarding-sun.glsl';
export const SUN_DETAIL = 'onboarding-sun-detail.glsl';
export const SUN_STAR = 'onboarding-star.glsl';
export const STAR_CLIP = 'onboarding-star.mp4';

const BASE: Sun = { width: 1280, height: 720, fps: 30, shader: SUN_SOURCE, opts: '', clip: '' };

/**
 * The named levels.
 * - `star` (the default): a clip of a star rendered beforehand
 *   (docs/onboarding-star.md), placed in the window by a shader that draws the
 *   surface's finest layer and the far light itself, per window pixel.
 * - `detail`: no clip, the sun drawn whole by its shader. The slow structure at the source's 1280x720, the
 *   fine layers and every edge per window pixel, so the picture is as sharp
 *   as the window is large and costs by its size. What a clip that does not
 *   open falls back to.
 * - `source`: everything at the source's size, scaled to the window as a
 *   video is. What it was until the fullscreen window showed its blocks; the
 *   cheapest, and the one to fall back on.
 * - `1080`, `1440`: `source` from a larger source, for comparing.
 */
export const SUN_LEVELS: Record<string, Partial<Sun>> = {
  detail: { shader: SUN_DETAIL },
  source: {},
  star: { width: 2368, height: 2072, shader: SUN_STAR, clip: STAR_CLIP },
  '1080': { width: 1920, height: 1080 },
  '1440': { width: 2560, height: 1440 },
};

export const SUN_DEFAULT = 'star';

/**
 * The switch's value as a level: a level's name, then any of `size=WxH`,
 * `fps=N`, `shader=<file or path>` and the shader's own `sun_*=value`, comma
 * separated (`1080,fps=60`, `sun_freeze=20`). What it does not understand it
 * ignores, so a typing mistake is the default and not a black window.
 */
export function sunArg(value: string | null | undefined): Sun {
  const sun: Sun = { ...BASE, ...SUN_LEVELS[SUN_DEFAULT] };
  const opts: string[] = [];
  for (const part of (value ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq < 0) {
      const level = SUN_LEVELS[part.toLowerCase()];
      if (level) Object.assign(sun, BASE, level);
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const v = part.slice(eq + 1).trim();
    if (key === 'size') {
      const m = /^(\d{2,5})x(\d{2,5})$/.exec(v);
      if (m) [sun.width, sun.height] = [Number(m[1]), Number(m[2])];
    } else if (key === 'fps') {
      const n = Number(v);
      if (n >= 1 && n <= 240) sun.fps = n;
    } else if (key === 'shader') {
      if (v) sun.shader = v;
    } else if (key === 'clip') {
      if (v) sun.clip = v;
    } else if (/^sun_[a-z_]+$/.test(key) && /^-?[\d.]+$/.test(v)) {
      opts.push(`${key}=${v}`);
    }
  }
  sun.opts = opts.join(',');
  return sun;
}

/// libavfilter's endless black picture of that size and rate, or the clip without end. `clip`
/// is its absolute path by now (`openOnboarding`). `movie` seeks back by itself at the end, and the
/// timestamps are counted afresh so that they go on rising over the join. Two decoding threads: one
/// per core is its default, and each holds frames of 15 MB (250 MB of them in all, measured).
export function sunPicture(sun: Sun): string {
  if (sun.clip) return `movie=${graphPath(sun.clip)}:loop=0:dec_threads=2,setpts=N/(${sun.fps}*TB)`;
  return `color=c=black:s=${sun.width}x${sun.height}:r=${sun.fps}`;
}
