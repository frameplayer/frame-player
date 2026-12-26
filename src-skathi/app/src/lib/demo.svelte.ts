/**
 * The demo state: the interface shown as if a film were playing, for onboarding's live preview. mpv
 * plays a synthetic source with a shader over it, so the backdrop goes down the path of a real
 * video; what the control bar says meanwhile is made up here.
 *
 * **Nothing of it may be remembered**: whatever records a file (the position, the title, Now
 * Playing) asks `demo.on` or `isDemoSource` first. The mirrors hold the made-up values against
 * mpv's own reports (`holdsMirror`).
 *
 * A leaf: it imports mpv's commands and nothing of the player's.
 */

import { windowPictureGate, windowPictureLaidOut, windowPictureShown } from '$host/window';
import { command, getProperty } from '$host/mpv';

import { demoAudioGraph, demoFileGraph, type DemoSound } from './demo-audio';
import { sunArg, sunPicture, SUN_LEVELS, type Sun } from './demo-sun';

/// The source, whose size and frame rate are the backdrop's level (`demo-sun.ts`). Its shape is not
/// the picture's: the demo stretches it over the window (`keepaspect=no`) and the shader lays the
/// picture out in the window's own pixels.
const PREFIX = 'av://lavfi:';
function picture(sun: Sun): string {
  return `${PREFIX}${sunPicture(sun)}`;
}

/// The source with a sound as a second output (`demo-audio.ts`). One source, so the picture and the
/// sound start, pause and stop together. The shipped loop without its file is a silent demo.
function demoSource(sun: Sun, audio: DemoSound, file: string | null): string {
  const bare = picture(sun);
  if (audio === 'file') return file ? `${bare}[out0];${demoFileGraph(file, 'out1')}` : bare;
  return audio ? `${bare}[out0];${demoAudioGraph(audio, 'out1')}` : bare;
}

/// By prefix, so a stored value or a late event is recognized whatever the size in it was.
export function isDemoSource(path: string | null | undefined): boolean {
  return !!path && path.startsWith(PREFIX);
}

/// What the bar shows: something for every part of the seekbar to draw.
export const DEMO = {
  title: 'Solar.Surface.Close-Up.2160p.HDR10.mkv',
  position: 18 * 60 + 42,
  duration: 52 * 60 + 10,
  chapters: [
    { index: 0, time: 0, title: 'Limb' },
    { index: 1, time: 7 * 60 + 5, title: 'Filaments' },
    { index: 2, time: 16 * 60 + 30, title: 'Active regions' },
    { index: 3, time: 29 * 60 + 48, title: 'Prominences' },
    { index: 4, time: 41 * 60 + 12, title: 'Corona' },
  ],
  buffered: [[0.3, 0.52]] as [number, number][],
} as const;

class Demo {
  on = $state(false);
  /// The ambience a demo plays, unless the host's `FPUI_ONBOARDING_AUDIO` says otherwise. It is
  /// only the source's graph: nothing here touches the viewer's volume or mute.
  audio = $state<DemoSound>('file');
  /// mpv has the demo's sound: its track is selected. A missing file, an FFmpeg without one of the
  /// filters, an output device that would not open: each leaves a silent demo, and the viewer is
  /// not told.
  heard = $state(false);
  /// How finely the backdrop is drawn, unless the host's `FPUI_ONBOARDING_SUN` says otherwise.
  sun = $state<Sun>(sunArg(''));

  /// Whether a demo with a sound is up: the volume's controls then act on the viewer's real volume,
  /// as over a film. Without one they are as inert as the rest.
  get sound(): boolean {
    return this.on && this.heard;
  }
  /// Paused by the viewer trying a click on the Habits step (`pauseDemo`), apart from the park.
  paused = $state(false);
}

export const demo = new Demo();

/// The mirrors a demo answers for itself. `time-pos` is not held but moved: the playhead creeps on
/// from the made-up position.
const HELD = new Set(['duration', 'media-title', 'chapter', 'chapter-list/count']);

/// Whether mpv's report of this property stays out of its mirror.
export function holdsMirror(name: string): boolean {
  return demo.on && HELD.has(name);
}

/// The made-up position the source's zero stands for. It moves when the viewer drags the demo's
/// playhead (`demoSeek`); mpv is never asked to seek.
let origin: number = DEMO.position;
let mpvAt = 0;

/// A demo's position for mpv's: the source counts from zero.
export function demoPosition(mpvPos: number): number {
  mpvAt = mpvPos;
  return Math.max(0, Math.min(DEMO.duration - 1, origin + mpvPos));
}

/// Put the demo's playhead at a time of its made-up film. Answers the position the bar should show.
export function demoSeek(to: number): number {
  origin = Math.max(0, Math.min(DEMO.duration - 1, to)) - mpvAt;
  return demoPosition(mpvAt);
}

export function demoChapterAt(time: number): number {
  let at = 0;
  for (const c of DEMO.chapters) if (c.time <= time) at = c.index;
  return at;
}

/// The unit the backdrop is laid out in: the window's height, or this much of its width where that
/// is less (the shader's own `min(h, 0.75 w)`).
const LAYOUT_UNIT = 0.75;

/// Tell the host that the picture is laid out in the window, from its middle, in that unit, or that
/// it no longer is. A fullscreen transition scales one held frame, and for this picture it has to
/// do so about the middle by the unit's ratio, or it ends on a jump. Not every host has the call.
function laidOut(on: boolean) {
  void windowPictureLaidOut({ unit: on ? LAYOUT_UNIT : 0 }).catch(() => {});
}

/// What the viewer had before the demo (their mpv.conf's), put back when it ends.
let saved: { shaders: string; opts: string; keepaspect: string } | null = null;

/// The source's packets are raw frames, 16 MB each for the clip, and mpv's own limit of 150 MiB
/// holds a third of a second: an audio output that buffers more finds no sound behind the full
/// queue and restarts the track over and over. Options of this file only.
const QUEUE = 'demuxer-max-bytes=800MiB,demuxer-readahead-secs=0';
function load(source: string): Promise<unknown> {
  pending = true;
  return command('loadfile', [source, 'replace', '-1', QUEUE]);
}

/// `pending`: the demo's source was asked for and mpv has not loaded it yet; only then is a failure
/// to open the demo's own. `leaving`: the demo is being stopped, and what fails is `rinse`'s.
let pending = false;
let leaving = false;

/// The viewer is opening a file: from here the demo asks mpv for nothing more, or a load of its own
/// could land after the file's and take its place.
let taken = false;

const ours = () => demo.on && !taken && !leaving;

/// The page is about to load a file of the viewer's (`beforeLoad`).
export function demoGivesWay() {
  opens++;
  if (demo.on) taken = true;
}

/// How many files of the viewer's were on their way so far: another number than before some wait is
/// a file asked for during it.
let opens = 0;
export const viewerOpens = () => opens;

/// Whether what mpv loads next may be the viewer's rather than the demo's.
export function demoTaken(): boolean {
  return demo.on && taken;
}

/// Drawn when the clip does not open: the shader of the sun that needs none.
let spare: string | null = null;

/// Whether the source now loading was asked for with a sound (`demoFailed`).
let withSound = false;

/// The demo's own gain, an audio filter beside whatever the viewer has, so the sound can step back
/// (`demoGain`) without touching the volume. Named, so that it can be told a level and taken out
/// again.
const GAIN = 'fpdemo';
let gain = 1;
/// The sound waits for its picture: mpv starts the audio when the first frame is queued, a second
/// or two before it is drawn, so the demo starts silent until the host says that frame is on screen
/// (`windowPictureShown`). A host without the call starts the sound with the source.
let held = false;
/// The level asked for meanwhile (`demoGain`), given when the wait ends.
let wanted = 1;
const SOUND_IN_MS = 600;
let gainTimer: ReturnType<typeof setInterval> | undefined;
/// The demo was paused from here (a window nobody can see): the one pause that is undone from here.
let parked = false;

/**
 * Take the demo's sound to a level (0..1 of itself) over `ms`, in 25 ms steps, too small to be
 * heard as steps. mpv's filter chain runs a fifth of a second ahead of the output, so the fade is
 * heard that much later.
 */
export function demoGain(to: number, ms: number) {
  clearInterval(gainTimer);
  gainTimer = undefined;
  if (!demo.on) return;
  if (held) {
    wanted = to;
    return;
  }
  const from = gain;
  const steps = Math.max(1, Math.round(ms / 25));
  let k = 0;
  const step = () => {
    k += 1;
    gain = from + ((to - from) * k) / steps;
    void command('af-command', [GAIN, 'volume', gain.toFixed(4)]).catch(() => {});
    if (k >= steps) {
      clearInterval(gainTimer);
      gainTimer = undefined;
    }
  };
  if (steps === 1) step();
  else gainTimer = setInterval(step, 25);
}

/// The level the demo's sound is at, or on its way through.
export function demoGainNow(): number {
  return gain;
}

/**
 * Stop the demo's clock while its window cannot be seen, or start it again: the sun costs a quarter
 * of a core to draw. Only a pause made here is undone here.
 */
export async function parkDemo(on: boolean) {
  if (!demo.on || parked === on) return;
  parked = on;
  await command('set', ['pause', on || demo.paused ? 'yes' : 'no']).catch(() => {});
}

/**
 * The viewer's pause of the demo, from a click tried on the Habits step. Undone on every way out of
 * that step (Onboarding.svelte's step change, `finishOnboarding`, `yieldToFile`); a park while it
 * holds leaves it paused on the way back.
 */
export async function pauseDemo(on: boolean) {
  if (!demo.on || demo.paused === on) return;
  demo.paused = on;
  await command('set', ['pause', on || parked ? 'yes' : 'no']).catch(() => {});
}

async function dropGain() {
  clearInterval(gainTimer);
  gainTimer = undefined;
  gain = 1;
  held = false;
  await command('af', ['remove', `@${GAIN}`]).catch(() => {});
}

/**
 * Whether the loaded source has a sound is read, not assumed, and read again a moment later: an
 * output device that will not open drops the track after the file has loaded.
 */
export async function demoLoaded() {
  pending = false;
  const read = async () => {
    if (!demo.on) return;
    const aid = withSound ? await getProperty('aid', 'string').catch(() => 'no') : 'no';
    if (demo.on) demo.heard = !!aid && aid !== 'no' && aid !== 'auto';
  };
  await read();
  setTimeout(() => void read(), 1500);
}

/**
 * mpv could not open the demo's source. With a sound in it, the sound is the likeliest reason: the
 * picture is asked for again alone. A clip that does not open either way gives its place to the sun
 * its shader draws. Answers whether the failure was taken care of; a file of the viewer's that did
 * not open (`taken`) never is.
 */
export function demoFailed(): boolean {
  if (!demo.on) return false;
  if (taken) {
    taken = false;
    return false;
  }
  if (leaving) return true;
  if (!pending) return false;
  if (!withSound) return drawSpare();
  withSound = false;
  demo.heard = false;
  console.warn('demo: the source with its sound did not open; playing the picture alone');
  void dropGain();
  void load(picture(demo.sun)).catch(() => {});
  return true;
}

function drawSpare(): boolean {
  if (!demo.sun.clip || !spare) return false;
  const shader = spare;
  spare = null;
  console.warn('demo: the clip did not open; drawing the sun instead');
  demo.sun = { ...demo.sun, width: 1280, height: 720, clip: '', ...SUN_LEVELS.detail };
  // Asked again before each: a file opened meanwhile has mpv and its shader list.
  void (async () => {
    await command('change-list', ['glsl-shaders', 'clr', '']);
    if (ours()) await command('change-list', ['glsl-shaders', 'append', shader]);
    if (ours()) await load(picture(demo.sun));
  })().catch(() => {});
  return true;
}

/**
 * Start the backdrop. The shader goes in before the file, so the first frame is already drawn by
 * it. The list is replaced, not added to: `glsl-shaders` outlives the file that set it, and an
 * upscaler left from the last film would run over the sun.
 */
export async function startDemo(shader: string, opts = '', audioFile: string | null = null, without: string | null = null) {
  spare = without;
  leaving = false;
  taken = false;
  demo.on = true;
  demo.heard = false;
  parked = false;
  demo.paused = false;
  origin = DEMO.position;
  mpvAt = 0;
  try {
    saved = {
      shaders: (await getProperty('glsl-shaders', 'string').catch(() => '')) ?? '',
      opts: (await getProperty('glsl-shader-opts', 'string').catch(() => '')) ?? '',
      keepaspect: (await getProperty('keepaspect', 'string').catch(() => '')) || 'yes',
    };
    const was = saved;
    await command('change-list', ['glsl-shaders', 'clr', '']);
    await command('change-list', ['glsl-shaders', 'append', shader]);
    await command('set', ['glsl-shader-opts', opts]);
    await command('set', ['keepaspect', 'no']);
    laidOut(true);
    await command('set', ['pause', 'no']);
    const source = demoSource(demo.sun, demo.audio, audioFile);
    withSound = source !== picture(demo.sun);
    if (withSound) {
      // Before the file, so that the chain is built once, with it in place.
      held = (await windowPictureGate().catch(() => false)) === true;
      wanted = 1;
      gain = held ? 0 : 1;
      await command('af', ['remove', `@${GAIN}`]).catch(() => {});
      await command('af', ['add', `@${GAIN}:lavfi=[volume=${held ? '0.0' : '1.0'}]`]).catch(() => {});
    }
    // A file of the viewer's came while this was set up: the demo's load would take its place, and
    // once it is shown (`yieldToFile`) nobody comes back for what was set after that.
    if (!ours()) {
      if (!demo.on) {
        saved = was;
        held = false;
        await restoreShaders();
      }
      return;
    }
    await load(source);
    if (held) {
      void windowPictureShown()
        .catch(() => {})
        .then(() => {
          if (!held) return;
          held = false;
          demoGain(wanted, SOUND_IN_MS);
        });
    }
  } catch (e) {
    await restoreShaders();
    demo.on = false;
    throw e;
  }
}

/// mpv's shader list and the picture's shape back to what they were, before a real file is shown.
/// Once for a demo: by a second call the list is the film's.
export async function restoreShaders() {
  if (!saved) return;
  const was = saved;
  saved = null;
  laidOut(false);
  await command('set', ['keepaspect', was.keepaspect]).catch(() => {});
  await command('set', ['glsl-shaders', was.shaders]).catch(() => {});
  await command('set', ['glsl-shader-opts', was.opts]).catch(() => {});
  await dropGain();
  if (parked || demo.paused) {
    parked = false;
    demo.paused = false;
    await command('set', ['pause', 'no']).catch(() => {});
  }
  withSound = false;
}

/// A thousand tiny frames a second, for `rinse`.
const RINSE = `${PREFIX}color=c=black:s=16x16:r=1000`;
const RINSE_MS = 250;

/**
 * Have mpv let go of the clip's raw frames. At the end of a file it puts the packets still queued
 * into a pool for the next one and frees them only as new packets are asked for
 * (demux/packet_pool.c), up to 400 MB held by the start screen. A source of many tiny packets goes
 * through first: a second of it is more than the pool can hold.
 */
async function rinse() {
  if (!demo.sun.clip) return;
  await command('loadfile', [RINSE]).catch(() => {});
  await new Promise((done) => setTimeout(done, RINSE_MS));
}

/// Stop it and leave mpv as it was found. The flag goes last, so the reports of the source's going
/// are still a demo's. Answers false when a file was opened meanwhile: mpv, its options and the bar
/// are that file's then, and the rest is `yieldToFile`'s.
export async function stopDemo(): Promise<boolean> {
  if (!demo.on) return false;
  leaving = true;
  if (!taken) await rinse();
  const path = await getProperty('path', 'string').catch(() => null);
  if (!demo.on || taken || (path && !isDemoSource(path))) return false;
  await command('stop').catch(() => {});
  return letGo();
}

/// The demo's end without a stop: mpv's options back, and the flag.
export async function letGo(): Promise<boolean> {
  await restoreShaders();
  if (!demo.on) return false;
  demo.on = false;
  demo.heard = false;
  return true;
}
