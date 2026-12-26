/**
 * How far the seek keys and a wheel's notch go. `short` is the arrows and `long`
 * is J/L, both the viewer's. The precise pair (Shift+arrows) is **not**
 * configurable: it is the exact one-second step.
 *
 * `wheel` says whether the vertical wheel is the volume, a seek (Shift+wheel is
 * then the other one, `wheel.ts`) or the zoom. The volume is the default because
 * on macOS a vertical two-finger swipe is the same event.
 *
 * A leaf on purpose: `keys.svelte.ts` reads it, and must not import mpv through it.
 */

import { DEFAULT_WHEEL_PREFS, cleanSens, type SpeedWheelMod, type WheelMode, type WheelPrefs } from './wheel';

const PREFS_KEY = 'frameplayer.seek';

/// The choices offered as pills; any other whole number of seconds in `STEP_MIN..STEP_MAX` can be typed.
export const SHORT_STEPS = [1, 2, 3, 5, 10] as const;
export const LONG_STEPS = [10, 15, 20, 30, 60] as const;
export const WHEEL_STEPS = [1, 5, 10, 30] as const;
export const WHEEL_MODES = ['volume', 'seek', 'zoom'] as const satisfies readonly WheelMode[];
export const SPEED_MODS = ['off', 'alt', 'ctrlShift'] as const satisfies readonly SpeedWheelMod[];
export const STEP_MIN = 1;
export const STEP_MAX = 600;

export type StepKind = 'short' | 'long' | 'wheel';

/// A typed step as it will be kept, or null for something that is not a number.
export function cleanStep(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return Math.min(STEP_MAX, Math.max(STEP_MIN, Math.round(value)));
}

class SeekSteps {
  short = $state(5);
  long = $state(10);
  wheel = $state<WheelMode>('volume');
  wheelStep = $state(5);
  /// The modifier that makes the wheel the playback speed anywhere over the video. Alt by default: nothing
  /// else listens to it.
  speedMod = $state<SpeedWheelMod>('alt');
  /// Per axis: turned around on top of what the system says, and the rate in percent. The two wheels are
  /// separate devices, which want neither the same rate nor always the same direction (`WheelFeel`).
  wheelPrefs = $state<WheelPrefs>({ ...DEFAULT_WHEEL_PREFS });
}

export const seekSteps = new SeekSteps();

export function loadSeekSteps() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as {
      short?: number;
      long?: number;
      wheel?: string;
      wheelStep?: number;
      speedMod?: string;
      wheelPrefs?: Partial<Record<keyof WheelPrefs, unknown>>;
    };
    const speedMod = SPEED_MODS.find((m) => m === saved.speedMod);
    if (speedMod) seekSteps.speedMod = speedMod;
    const w = saved.wheelPrefs;
    if (w && typeof w === 'object') {
      seekSteps.wheelPrefs = {
        reverseX: w.reverseX === true,
        reverseY: w.reverseY === true,
        sensX: cleanSens(w.sensX),
        sensY: cleanSens(w.sensY),
      };
    }
    const short = cleanStep(Number(saved.short));
    const long = cleanStep(Number(saved.long));
    const wheel = WHEEL_MODES.find((m) => m === saved.wheel);
    const wheelStep = cleanStep(Number(saved.wheelStep));
    if (short) seekSteps.short = short;
    if (long) seekSteps.long = long;
    if (wheel) seekSteps.wheel = wheel;
    if (wheelStep) seekSteps.wheelStep = wheelStep;
  } catch {
    // corrupt entry: the defaults stay
  }
}

export function setSeekStep(which: StepKind, value: number) {
  const v = cleanStep(value);
  if (v === null) return;
  if (which === 'short') seekSteps.short = v;
  else if (which === 'long') seekSteps.long = v;
  else seekSteps.wheelStep = v;
  save();
}

export function setWheelMode(mode: WheelMode) {
  seekSteps.wheel = mode;
  save();
}

export function setSpeedMod(mod: SpeedWheelMod) {
  seekSteps.speedMod = mod;
  save();
}

export function setWheelPref<K extends keyof WheelPrefs>(key: K, value: WheelPrefs[K]) {
  seekSteps.wheelPrefs = {
    ...seekSteps.wheelPrefs,
    [key]: typeof value === 'number' ? cleanSens(value) : value,
  };
  save();
}

function save() {
  const { short, long, wheel, wheelStep, speedMod, wheelPrefs } = seekSteps;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ short, long, wheel, wheelStep, speedMod, wheelPrefs }));
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}
