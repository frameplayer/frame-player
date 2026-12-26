/**
 * The demo's sound: a quiet ambience under the onboarding backdrop, as a second output of the
 * filter graph mpv is already playing. Pure: names in, a graph out.
 *
 * **What plays is a file** (`AMBIENCE_FILE`), decoded once and repeated as samples (`aloop`), so
 * the join is exact; `amovie`'s own `loop=0` seeks the file and is not. It is held in memory: 18 MB
 * as 16-bit samples.
 *
 * **The synthetic candidates** (`DEMO_AUDIO`, by the host's switch) are graphs of `sine` sources,
 * far cheaper than one `aevalsrc`, moved by `volume` with `eval=frame`. Every period is a divisor
 * of `LOOP_S`, so the sound repeats exactly.
 *
 * Either starts silent (`FADE_S`) and is quiet by construction; the viewer's own volume applies on
 * top.
 */

export const DEMO_AUDIO = ['drone', 'pad', 'deep'] as const;
export type DemoAudio = (typeof DEMO_AUDIO)[number];

/// In seconds.
export const LOOP_S = 80;
/// In seconds.
export const FADE_S = 3;
const RATE = 48000;

/// The shipped loop, one of the synthetic candidates, or nothing.
export type DemoSound = 'file' | DemoAudio | null;

/// The shipped loop, beside the backdrop's shader (`src-skathi/shaders`).
export const AMBIENCE_FILE = 'onboarding-ambience.ogg';
/// In samples at `RATE`: 96 s. `aloop` is told it, and a file of another length would be cut or
/// padded.
export const AMBIENCE_SAMPLES = 4_608_000;

/**
 * What the host's switch asks for: nothing set is the shipped loop, `off` (or `0`, `none`, `no`)
 * silence, a candidate's name that candidate, anything else the default.
 */
export function demoAudioArg(value: string | null | undefined): DemoSound {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'off' || v === '0' || v === 'none' || v === 'no') return null;
  return (DEMO_AUDIO as readonly string[]).includes(v) ? (v as DemoAudio) : 'file';
}

/**
 * A path as a filter graph takes one, where it is an option's value. Two layers each take their own
 * escapes off: the option parser (`\`, `'`, `:`) and before it the graph parser (`\`, `'`, `[ ] ,
 * ;`).
 */
export function graphPath(path: string): string {
  const option = path.replace(/[\\':]/g, (c) => `\\${c}`);
  return option.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

/** The shipped loop's graph, ending in the pad `out`. */
export function demoFileGraph(path: string, out = 'out1'): string {
  return (
    `amovie=${graphPath(path)},aformat=sample_fmts=s16:channel_layouts=stereo,` +
    `aloop=loop=-1:size=${AMBIENCE_SAMPLES},afade=t=in:d=${FADE_S}[${out}]`
  );
}

/// A frequency on the loop's grid: a whole number of cycles in `LOOP_S`.
function snap(hz: number): number {
  return Math.round(hz * LOOP_S) / LOOP_S;
}

interface Voice {
  /// Hz, before the ears are spread apart.
  hz: number;
  /// 0..1, of the oscillator's own level (an eighth of full scale).
  level: number;
  /// A slow swell: its period in seconds (a divisor of `LOOP_S`), where in the period it peaks
  /// (0..1), and how deep it goes (0 none, 1 to silence).
  swell?: { period: number; at: number; depth: number };
  /// A window instead of a swell: heard around `at` (0..1 of `period`), silent for the rest, the
  /// wider the smaller `sharp` is.
  window?: { period: number; at: number; sharp: number };
}

/// One ear's graph of a voice: an oscillator, its gain, its movement.
function voice(v: Voice, spread: number, label: string): string {
  const hz = snap(v.hz * (1 + spread));
  let gain = `volume=${v.level.toFixed(3)}`;
  if (v.swell) {
    const { period, at, depth } = v.swell;
    const lo = (1 - depth).toFixed(3);
    gain = `volume=eval=frame:volume='${v.level.toFixed(3)}*(${lo}+${depth.toFixed(3)}*(0.5+0.5*cos(2*PI*(t/${period}-${at}))))'`;
  } else if (v.window) {
    const { period, at, sharp } = v.window;
    gain = `volume=eval=frame:volume='${v.level.toFixed(3)}*pow(max(0\\,cos(2*PI*(t/${period}-${at})))\\,${sharp})'`;
  }
  return `sine=f=${hz}:r=${RATE},${gain}[${label}]`;
}

/// Brown or pink noise through a band, with a swell: wind, or a rumble.
function noise(color: 'brown' | 'pink', seed: number, band: string, level: number, period: number, at: number, label: string): string {
  return (
    `anoisesrc=c=${color}:r=${RATE}:a=0.5:s=${seed},${band},` +
    `volume=eval=frame:volume='${level.toFixed(3)}*(0.55+0.45*cos(2*PI*(t/${period}-${at})))'[${label}]`
  );
}

interface Recipe {
  voices: Voice[];
  /// How far apart the two ears are tuned, as a fraction of the frequency: the slow beating makes a
  /// sine a pad.
  spread: number;
  /// Noise layers per ear: (ear) => graph pieces and their labels.
  noise?: (ear: 0 | 1, tag: string) => { graph: string; label: string }[];
  /// What the mix goes through before the fade.
  finish: string;
}

/// Four chords, each heard for half the loop around its own quarter, so that two overlap at any
/// moment and their powers sum to one (cos² + sin²).
const CHORDS: number[][] = [
  [220.0, 261.63, 329.63, 493.88], // A minor, add 9
  [174.61, 220.0, 261.63, 329.63], // F major 7
  [130.81, 196.0, 246.94, 329.63], // C major 7
  [196.0, 246.94, 293.66, 329.63], // G 6
];

const RECIPES: Record<DemoAudio, Recipe> = {
  // A warm drone: a low fifth with its octaves, the upper partials breathing at their own slow
  // rates.
  drone: {
    spread: 0.0016,
    voices: [
      { hz: 55.0, level: 0.7 },
      { hz: 82.41, level: 0.7, swell: { period: 40, at: 0.1, depth: 0.5 } },
      { hz: 110.0, level: 0.8, swell: { period: 80, at: 0.5, depth: 0.4 } },
      { hz: 164.81, level: 0.6, swell: { period: 20, at: 0.3, depth: 0.7 } },
      { hz: 220.0, level: 0.45, swell: { period: 16, at: 0.7, depth: 0.8 } },
      { hz: 329.63, level: 0.2, swell: { period: 10, at: 0.2, depth: 0.9 } },
      { hz: 440.0, level: 0.08, swell: { period: 40, at: 0.6, depth: 0.9 } },
    ],
    finish: 'lowpass=f=1200,aecho=0.9:0.7:310|470:0.28|0.2,volume=0.33',
  },
  // An airy pad: four chords fading into one another, with a breath of filtered pink noise.
  pad: {
    spread: 0.0022,
    voices: CHORDS.flatMap((chord, k) =>
      chord.map((hz, n) => ({
        hz,
        level: n === 0 ? 0.5 : 0.36,
        window: { period: LOOP_S, at: k / CHORDS.length + 0.125, sharp: 2 },
      })),
    ),
    noise: (ear, tag) => [
      { graph: noise('pink', 11 + ear, 'bandpass=f=2600:w=1800:t=h', 0.035, 20, ear * 0.5, `${tag}n`), label: `${tag}n` },
    ],
    finish: 'lowpass=f=3200,aecho=0.9:0.75:260|430|690:0.34|0.25|0.17,volume=0.39',
  },
  // Deep: a rumble of brown noise under a sub tone, and a few high partials that come and go.
  deep: {
    spread: 0.0012,
    voices: [
      { hz: 41.2, level: 0.9 },
      { hz: 61.74, level: 0.55, swell: { period: 40, at: 0.4, depth: 0.6 } },
      { hz: 82.41, level: 0.45, swell: { period: 80, at: 0.0, depth: 0.5 } },
      { hz: 123.47, level: 0.4, swell: { period: 20, at: 0.6, depth: 0.8 } },
      { hz: 164.81, level: 0.25, swell: { period: 16, at: 0.2, depth: 0.8 } },
      { hz: 1318.5, level: 0.2, window: { period: 20, at: 0.15, sharp: 6 } },
      { hz: 1975.5, level: 0.16, window: { period: 16, at: 0.55, sharp: 6 } },
      { hz: 2637.0, level: 0.12, window: { period: 40, at: 0.8, sharp: 10 } },
      { hz: 3520.0, level: 0.08, window: { period: 80, at: 0.35, sharp: 14 } },
    ],
    noise: (ear, tag) => [
      { graph: noise('brown', 21 + ear, 'lowpass=f=140', 0.5, 16, ear * 0.25, `${tag}n`), label: `${tag}n` },
    ],
    finish: 'aecho=0.9:0.7:370|590|880:0.3|0.24|0.16,volume=0.5',
  },
};

/**
 * A candidate's filter graph, ending in the pad `out`: stereo, 48 kHz. `fade: false` is for a file
 * that is to loop.
 */
export function demoAudioGraph(name: DemoAudio, out = 'out1', { fade = true }: { fade?: boolean } = {}): string {
  const recipe = RECIPES[name];
  const parts: string[] = [];
  const ears: string[] = [];
  for (const ear of [0, 1] as const) {
    const tag = ear === 0 ? 'l' : 'r';
    const labels: string[] = [];
    recipe.voices.forEach((v, i) => {
      const label = `${tag}${i}`;
      parts.push(voice(v, ear === 0 ? -recipe.spread : recipe.spread, label));
      labels.push(label);
    });
    for (const n of recipe.noise?.(ear, tag) ?? []) {
      parts.push(n.graph);
      labels.push(n.label);
    }
    parts.push(`${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:normalize=0[${tag}]`);
    ears.push(`[${tag}]`);
  }
  const tail = fade ? `,afade=t=in:d=${FADE_S}` : '';
  parts.push(`${ears.join('')}amerge=inputs=2,${recipe.finish}${tail},aformat=sample_fmts=fltp:channel_layouts=stereo[${out}]`);
  return parts.join(';');
}
