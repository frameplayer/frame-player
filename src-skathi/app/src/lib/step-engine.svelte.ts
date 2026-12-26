/**
 * The FFmpeg-sidecar frame stepper. **Disabled**: `USE_STEP_ENGINE` is false, and
 * every entry point hands over to `frame-step.svelte.ts` (docs/architecture.md).
 *
 * While it is on, frames come from the sidecar and mpv sits paused behind the
 * canvas overlay, walked to the displayed frame by a background pre-seek so
 * that resuming playback is instant.
 */

import { stepEnter, stepExit, stepMove, stepPrewarm } from '$host/step-engine';
import { command, getProperty, setProperty } from '$host/mpv';

import { frameStepBeforePlay, frameStepBy } from './frame-step.svelte';
import { player, togglePause as mpvTogglePause, waitPlaybackSettled } from './player.svelte';
import { seek } from './seek.svelte';

/// Off: mpv's own steps give the correct picture (HDR tone mapping).
export const USE_STEP_ENGINE: boolean = false;

class Step {
  /// The canvas overlay is showing a sidecar frame.
  on = $state(false);
  pts = $state(0);
  canvas = $state<HTMLCanvasElement | null>(null);
}

export const step = new Step();

/// One step at a time: the sidecar is a single decode session.
let busy = false;
let preSeekTimer: ReturnType<typeof setTimeout> | undefined;
let prewarmTimer: ReturnType<typeof setTimeout> | undefined;

function drawStepFrame(buf: ArrayBuffer) {
  const dv = new DataView(buf);
  const w = dv.getUint32(0, true);
  const h = dv.getUint32(4, true);
  const pts = dv.getFloat64(8, true);
  if (step.canvas) {
    if (step.canvas.width !== w) step.canvas.width = w;
    if (step.canvas.height !== h) step.canvas.height = h;
    const px = new Uint8ClampedArray(buf, 16);
    step.canvas.getContext('2d')!.putImageData(new ImageData(px, w, h), 0, 0);
  }
  step.pts = pts;
  seek.value = pts;
}

function schedulePreSeek() {
  clearTimeout(preSeekTimer);
  preSeekTimer = setTimeout(() => {
    void command('seek', [step.pts, 'absolute+exact']).catch(() => {});
  }, 150);
}

export function schedulePrewarm() {
  clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(() => {
    if (player.filePath && !step.on) {
      void stepPrewarm({ path: player.filePath, pos: player.timePos }).catch(() => {});
    }
  }, 150);
}

/** Step one frame. False when the press was turned away (no file, a step still running). */
export async function stepBy(delta: number): Promise<boolean> {
  if (!player.hasFile || busy) return false;
  if (!USE_STEP_ENGINE) return frameStepBy(delta);
  busy = true;
  try {
    if (!step.on) {
      if (!player.filePath) throw new Error('no path');
      await setProperty('pause', true);
      const pos = (await getProperty('time-pos', 'double').catch(() => null)) ?? player.timePos;
      const entry = await stepEnter<ArrayBuffer>({ path: player.filePath, pos });
      step.on = true;
      drawStepFrame(entry);
    }
    const buf = await stepMove<ArrayBuffer>({ delta });
    drawStepFrame(buf);
    schedulePreSeek();
  } catch {
    cancelStep();
    void command(delta < 0 ? 'frame-back-step' : 'frame-step', []);
  } finally {
    busy = false;
  }
  return true;
}

/** Exit without seeking: used when the user is about to set the position. */
export function cancelStep() {
  if (!step.on) return;
  step.on = false;
  clearTimeout(preSeekTimer);
  void stepExit().catch(() => {});
}

/** Syncs mpv to the displayed frame and exits (before a relative seek). */
export function flushStepThenCancel() {
  clearTimeout(preSeekTimer);
  void command('seek', [step.pts, 'absolute+exact']).catch(() => {});
  cancelStep();
}

/** Exit and resume: the canvas hides only once mpv is on the frame. */
export async function exitStep(unpause: boolean) {
  if (!step.on) return;
  clearTimeout(preSeekTimer);
  try {
    const settled = waitPlaybackSettled(250);
    await command('seek', [step.pts, 'absolute+exact']);
    await settled;
  } catch {
    // ignore
  }
  step.on = false;
  void stepExit().catch(() => {});
  if (unpause) await setProperty('pause', false).catch(() => {});
}

/** Play/pause; while the overlay is up mpv is parked behind it, and the first press means "play". */
export async function togglePlayback() {
  if (!player.hasFile) return;
  if (step.on) {
    await exitStep(true);
    return;
  }
  // mpv may be decoding backward for the frame stepper. If it refuses to turn forward, it does not play.
  if (player.paused) {
    try {
      await frameStepBeforePlay();
    } catch {
      return;
    }
  }
  await mpvTogglePause();
}
