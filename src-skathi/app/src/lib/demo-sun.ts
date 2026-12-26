/**
 * How finely the demo's backdrop is drawn: the size and rate of the synthetic source, the shader
 * over it and its options. The host's `FPUI_ONBOARDING_SUN` may choose otherwise.
 */

import { graphPath } from './demo-audio';

export interface Sun {
  /// A shader hooked on the source runs once per pixel of it; one hooked on the output ignores this
  /// size.
  width: number;
  height: number;
  /// The backdrop's clock, and how often it is drawn.
  fps: number;
  /// The shader's file in the resources' `shaders/`, or an absolute path.
  shader: string;
  /// More options for the shader (`name=value,...`), after the demo's own.
  opts: string;
  /// A clip to play under the shader: a file in the resources' `shaders/`, or an absolute path; ''
  /// for none.
  clip: string;
}

export const SUN_SOURCE = 'onboarding-sun.glsl';
export const SUN_DETAIL = 'onboarding-sun-detail.glsl';
export const SUN_STAR = 'onboarding-star.glsl';
export const STAR_CLIP = 'onboarding-star.mp4';

const BASE: Sun = { width: 1280, height: 720, fps: 30, shader: SUN_SOURCE, opts: '', clip: '' };

/**
 * The named levels.
 * - `star` (the default): a clip rendered beforehand (docs/onboarding-star.md), placed in the
 *   window by a shader that draws the finest layer and the far light itself, per window pixel.
 * - `detail`: no clip; the fine layers and every edge per window pixel, so it costs by the window's
 *   size. What a clip that does not open falls back to.
 * - `source`: everything at the source's size, scaled to the window: the cheapest.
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
 * The switch's value as a level: a level's name, then any of `size=WxH`, `fps=N`, `shader=<file or
 * path>`, `clip=<file or path>` and the shader's own `sun_*=value`, comma separated
 * (`1080,fps=60`). What it does not understand it ignores.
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

/// libavfilter's endless black picture, or the clip without end (`clip` is its absolute path by
/// now). `movie` seeks back by itself at the end, and the timestamps are counted afresh so that
/// they go on rising over the join. Two decoding threads: the default, one per core, holds 250 MB
/// of frames.
export function sunPicture(sun: Sun): string {
  if (sun.clip) return `movie=${graphPath(sun.clip)}:loop=0:dec_threads=2,setpts=N/(${sun.fps}*TB)`;
  return `color=c=black:s=${sun.width}x${sun.height}:r=${sun.fps}`;
}
