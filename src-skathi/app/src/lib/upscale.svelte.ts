/**
 * The upscaler: what enlarges the picture when it is drawn larger than it was decoded, and beside it the SDR-to-HDR
 * switch (upscale-plan.ts has the arithmetic).
 *
 * **Three scopes, and the narrower wins** (`resolveUpscale`): the file, its playlist, the plugin that opened it.
 * Deliberately no global one: whether a picture is worth enlarging is a property of the source. **`glsl-shaders`
 * and `vf` leak across `loadfile`**, so every file gets the list it should have, but only sent when it changes,
 * since either makes mpv rebuild. The viewer's own shader list (`userShaders`) and filters are never touched.
 */

import { demo } from './demo.svelte';
import { join } from '$host/paths';
import { command, getProperty, onRenderBusy } from '$host/mpv';
import { hdrStatus, systemUpscalers, systemUpscalersActive, systemUpscalerTurnOn } from '$host/system';
import { neuralSpeed, neuralWanted as tellWanted } from '$host/neural';
import { currentMonitor } from '$host/window';

import { upscaleScopes, writeUpscale } from './history.svelte';
import { locale, t } from './i18n.svelte';
import { applyMotion, findMotion, initMotion, keepMotion, motion, motionForgetRefusal, motionStepAside, tellMotion, watchMotion } from './motion.svelte';
import { initNeural, neural, removeNeural } from './neural.svelte';
import { showOsd } from './osd.svelte';
import { player, userConfOptionNames } from './player.svelte';
import {
  animeModels,
  appleFits,
  denoiseWanted,
  hdrConversionWanted,
  isHdrTransfer,
  isSystemMode,
  modeInForce,
  NEURAL_FILTER,
  NEURAL_LABEL,
  neuralFits,
  neuralWanted,
  nextUpscale,
  NO_SYSTEM_UPSCALERS,
  offeredModes,
  resolveUpscale,
  shaderFiles,
  shaderFor,
  shaderToSend,
  upscaleEngaged,
  upscaleRatio,
  upscaleWrites,
  VPP_LABEL,
  vfCommands,
  vppChain,
  vppFilter,
  vppPeakFilter,
  rtxTakes,
  vppScale,
  type AnimeModel,
  type ShaderMode,
  type SystemUpscalers,
  type UpscaleMode,
  type UpscaleScope,
} from './upscale-plan';

export type { AnimeModel, UpscaleMode, UpscaleScope };

/// The player's, not a source's.
const MODEL_KEY = 'frameplayer.upscale.animeModel';
const HDR_KEY = 'frameplayer.upscale.rtxHdr';
const DENOISE_KEY = 'frameplayer.upscale.denoise';
/// The grain filter after a driver upscaler smears the picture more than the grain it removes: neither offered nor
/// sent, whatever is stored (docs/ROADMAP-v2.md V2-28).
const DENOISE_ENABLED = false;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A choice that is not kept is still in force until the player closes.
  }
}

function storedModel(): AnimeModel {
  const model = stored(MODEL_KEY);
  return model === 'detail' || model === 'neural' ? model : 'fast';
}

class Upscale {
  /// The mode chosen for the file playing now.
  chosen = $state<UpscaleMode>('off');
  /// Where `chosen` came from, and where a change in the panel goes.
  scope = $state<UpscaleScope>('file');
  /// A link has no playlist scope to offer, nor a plugin's film without a group.
  hasFolder = $state(true);
  /// The plugin whose film this is, by its id: the third scope is offered only then.
  plugin = $state<string | null>(null);
  /// The viewer's mpv.conf sets shaders of its own.
  userShaders = $state(false);
  chosenModel = $state<AnimeModel>(storedModel());
  /// What the driver has; nothing until the host has answered.
  caps = $state<SystemUpscalers>(NO_SYSTEM_UPSCALERS);
  /// What our VideoToolbox filter says it is doing (`vf-metadata/fpvpp`): `active`, `starting` (the first session
  /// on a Mac loads the model for over a second), `passthrough` with a reason, or nothing yet.
  apple = $state<{ state: string; reason: string }>({ state: '', reason: '' });
  hdr = $state(stored(HDR_KEY) === '1');
  denoise = $state(stored(DENOISE_KEY) === '1');
  /// The display the window is on: whether it can show HDR at all, whether the picture goes out as HDR now, and its
  /// size in device pixels, which the driver upscalers enlarge to.
  display = $state({ hdrCapable: false, hdrOutput: false, w: 0, h: 0 });

  /// Whether the NVIDIA driver is applying each now, as the host's test frame showed; null while unknown. With "RTX
  /// Video Enhancements" off in the NVIDIA app the driver accepts the request and does nothing.
  applied = $state<{ rtx: boolean | null; rtxHdr: boolean | null }>({ rtx: null, rtxHdr: null });

  /// The peak RTX Video HDR converts to, as the NVIDIA app has it set; null until read, or where it cannot be.
  hdrPeak = $state<number | null>(null);

  /// The host can turn them on in the driver itself (`nvidia_switch.rs`). Not once it tried and could not: the
  /// panel then says where the switch is.
  canTurnOn = $state(false);
  turnOnFailed = $state({ rtx: false, rtxHdr: false });
  turningOn = $state(false);

  get mode(): UpscaleMode {
    return modeInForce(this.chosen, this.caps);
  }

  /// The network in force. Until the host has said what it can run, the choice: the light shader would be compiled
  /// for that moment.
  get model(): AnimeModel {
    return this.chosenModel === 'neural' && neural.known && !neural.supported ? 'fast' : this.chosenModel;
  }

  get models(): AnimeModel[] {
    return animeModels(neural.supported);
  }

  /// AnimeJaNai is chosen for this picture.
  get neuralChosen(): boolean {
    return this.mode === 'anime' && this.model === 'neural';
  }

  /**
   * Why AnimeJaNai is not to be had for this picture, or null when it has it or is about to: the light shader
   * stands in only then, or a film would begin with a shader compiled for the moment the network takes to load.
   */
  get neuralOut(): 'missing' | 'hdr' | 'size' | 'format' | 'slow' | 'failed' | null {
    if (!neural.known) return null;
    if (!neural.installed) return 'missing';
    const fits = neuralFits(player.decoded, player.sourceTransfer);
    if (fits === 'hdr' || fits === 'size') return fits;
    const state = neural.engine?.state;
    return state === 'slow' || state === 'failed' || state === 'size' || state === 'format' ? state : null;
  }

  get offered(): UpscaleMode[] {
    return offeredModes(this.caps);
  }

  /// How far the picture is enlarged on screen, as the shaders measure it.
  get ratio(): { x: number; y: number } | null {
    return upscaleRatio(player.osd, player.decoded, player.voRotate);
  }

  /// The shader the mode puts in for this source.
  get shader(): ShaderMode | null {
    if (this.neuralChosen && !this.neuralOut) return null;
    return shaderFor(this.mode, this.model, player.decoded);
  }

  /// That shader is actually running at this size.
  get engaged(): boolean {
    return upscaleEngaged(this.shader, this.ratio);
  }

  /// The factor a driver upscaler enlarges this source by on this display, or null when it stays out.
  get systemScale(): number | null {
    if (this.mode !== 'rtx' && this.mode !== 'intel') return null;
    if (isHdrTransfer(player.sourceTransfer)) return null;
    if (this.mode === 'rtx' && rtxTakes(player.decoded) === false) return null;
    return vppScale(player.decoded, player.voRotate, this.display);
  }

  /// NVIDIA's upscaler is enlarging this picture now.
  get rtxOn(): boolean {
    return this.mode === 'rtx' && this.systemScale !== null && this.applied.rtx !== false;
  }

  /// The grain filter has a place in the panel.
  get denoiseOffered(): boolean {
    return DENOISE_ENABLED && (this.mode === 'rtx' || this.mode === 'intel') && !this.userShaders;
  }

  /// The grain filter is in mpv's list for this picture.
  get denoiseActive(): boolean {
    return DENOISE_ENABLED && !this.userShaders && denoiseWanted(this.denoise, this.mode, this.systemScale, this.applied.rtx);
  }

  get appleFits(): boolean | null {
    return appleFits(this.caps, player.decoded, player.sourceTransfer);
  }

  /// The driver is converting this picture to HDR now.
  get hdrActive(): boolean {
    return hdrConversionWanted(this.hdr, this.caps, this.display.hdrOutput, player.sourceTransfer);
  }

  /// The shader in mpv's list, as of the last change that mpv took. Not always `shader`: the list outlives
  /// `loadfile`, and the next file's own is sent only once it has loaded.
  given = $state<ShaderMode | 'denoise' | null>(null);

  /// One of mpv's render calls has been running for a while: since when, in `Date.now()` terms, or 0.
  renderBusySince = $state(0);

  /// mpv is compiling our shader and the picture stands still: since when, or 0. A long render with one of our
  /// shaders in the list is a compile; without one it is something else.
  preparingSince = $derived(this.given && !this.userShaders && !demo.on && player.hasFile ? this.renderBusySince : 0);
}

export const upscale = new Upscale();

/// Where the shaders are, once `initUpscale` has been told.
let shaderDir: string | null = null;
/// The shader files mpv has been given, joined. Undefined when unknown: before the first send, and after one that
/// failed.
let sent: string | undefined;
/// The same for our video-processor filters, as one chain (`vppChain`).
let sentFilter: string | null | undefined;
/// Whether AnimeJaNai's filter is in mpv's list. Undefined when unknown: a new mpv is given the options the one
/// before it had, `vf` among them.
let sentNeural: boolean | undefined;
/// mpv would not take it: not asked again before the next file or choice.
let neuralRefused = false;
/// What the engine was last told of the picture's size on screen and of the speed.
let toldWanted = true;
let toldSpeed = 1;

/// Called once mpv is up, with the shader directory (`resource_dir/shaders`).
export function initUpscale(dir: string) {
  shaderDir = dir;
  sent = undefined;
  sentFilter = undefined;
  sentNeural = undefined;
  neuralRefused = false;
  neural.engine = null;
  upscale.userShaders = userConfOptionNames().some((n) => n.startsWith('glsl-shader'));
  initMotion();
  void lookForMotion();
  void initNeural(neuralChanged);
  // A file that finished loading before the directory was known.
  if (player.hasFile) void apply();
  void systemUpscalers().then((caps) => {
    upscale.caps = caps;
    void refreshUpscaleDisplay();
    if (player.hasFile) void apply();
    // The switch left on from an earlier run: the driver's peak, for the label.
    void refreshUpscaleApplied();
  });
}

/// Smooth motion's own question, and the filter put in or out by the answer.
async function lookForMotion() {
  await findMotion();
  if (player.hasFile) void apply();
}

/// Where a shader shipped with the player is, or null before the resource directory is known.
export async function shaderFile(name: string): Promise<string | null> {
  return shaderDir ? join(shaderDir, name) : null;
}

/// The shader list was changed by somebody else (a demo, which clears it on its way out).
export function upscaleForget() {
  sent = undefined;
  upscale.given = null;
}

/// The Windows host answers from a task, so a slow read may finish after a newer one.
let displayAsked = 0;
let displayTaken = 0;

/**
 * Read the display: its size and its HDR state. The viewer's "HDR output" setting is mpv's `target-colorspace-hint`
 * (`no` is SDR on any display).
 */
export async function refreshUpscaleDisplay() {
  const { rtx, rtxHdr, intel } = upscale.caps;
  if (!rtx && !rtxHdr && !intel) return;
  const seq = ++displayAsked;
  const [st, hint, mon] = await Promise.all([
    rtxHdr ? hdrStatus() : null,
    rtxHdr ? getProperty('target-colorspace-hint', 'string').catch(() => null) : null,
    currentMonitor().catch(() => null),
  ]);
  if (seq < displayTaken) return;
  displayTaken = seq;
  const was = upscale.display;
  // What a read could not say stays as it was: not knowing is not a change.
  const next = {
    hdrCapable: st ? st.supported : was.hdrCapable,
    hdrOutput: st ? st.enabled && hint !== 'no' : was.hdrOutput,
    w: mon ? mon.size.width : was.w,
    h: mon ? mon.size.height : was.h,
  };
  if (next.hdrCapable === was.hdrCapable && next.hdrOutput === was.hdrOutput && next.w === was.w && next.h === was.h) return;
  upscale.display = next;
  if (player.hasFile) void apply();
}

let appliedAsked = 0;

/**
 * Ask the host whether the driver really applies what is switched on here, when one of the two is chosen and when
 * the picture panel opens: the viewer may flip the switch in the NVIDIA app while the player runs. Whether this answer was
 * the one taken.
 */
export async function refreshUpscaleApplied(): Promise<boolean> {
  const rtx = upscale.mode === 'rtx';
  const hdr = upscale.hdr && upscale.caps.rtxHdr;
  if (!rtx && !hdr) return false;
  const seq = ++appliedAsked;
  const st = await systemUpscalersActive();
  if (seq !== appliedAsked) return false;
  if (st.rtx) upscale.turnOnFailed.rtx = false;
  if (st.rtxHdr) upscale.turnOnFailed.rtxHdr = false;
  // A new object would wake everything that reads it for nothing.
  if (st.canTurnOn !== upscale.canTurnOn) upscale.canTurnOn = st.canTurnOn;
  if (st.rtx !== upscale.applied.rtx || st.rtxHdr !== upscale.applied.rtxHdr) {
    const was = upscale.applied;
    upscale.applied = { rtx: st.rtx, rtxHdr: st.rtxHdr };
    // Switched on under a running film: the driver looks at the switch when a video processor is made.
    if ((rtx && was.rtx === false && st.rtx) || (upscale.hdrActive && was.rtxHdr === false && st.rtxHdr)) remakeFilter();
    // The grain filter follows an upscaler that really runs.
    if (player.hasFile) void apply();
  }
  if (st.rtxHdrPeak !== upscale.hdrPeak) {
    upscale.hdrPeak = st.rtxHdrPeak;
    if (player.hasFile) void apply();
  }
  return true;
}

/// The panel offers to turn this one on in the driver.
export function turnOnOffered(kind: 'rtx' | 'rtxHdr'): boolean {
  return upscale.applied[kind] === false && upscale.canTurnOn && !upscale.turnOnFailed[kind];
}

/// Turn RTX Video Super Resolution or RTX Video HDR on in the NVIDIA driver, for every program: only on a press.
export async function turnOnInDriver(kind: 'rtx' | 'rtxHdr') {
  if (upscale.turningOn || !turnOnOffered(kind)) return;
  upscale.turningOn = true;
  try {
    const done = await systemUpscalerTurnOn(kind);
    const told = await refreshUpscaleApplied();
    // A host that said no while the driver applies it, or an answer a newer question overtook, is not a failure.
    if (upscale.applied[kind] === false && (told || !done)) upscale.turnOnFailed[kind] = true;
  } finally {
    upscale.turningOn = false;
  }
}

/// How often the display is asked while the switch is on and a file plays: Windows HDR can be turned on and off
/// under the player (Win+Alt+B).
const DISPLAY_POLL_MS = 3000;

/// How often our VideoToolbox filter is asked what it is doing: it starts its session off the decoder's thread, and
/// it can give up on a file.
const APPLE_POLL_MS = 1000;

async function refreshApple() {
  if (upscale.mode !== 'apple' || !player.hasFile || !sentFilter) {
    if (upscale.apple.state) upscale.apple = { state: '', reason: '' };
    return;
  }
  const [state, reason] = await Promise.all([
    getProperty(`vf-metadata/${VPP_LABEL}/state`, 'string').catch(() => null),
    getProperty(`vf-metadata/${VPP_LABEL}/reason`, 'string').catch(() => null),
  ]);
  const next = { state: state ?? '', reason: reason ?? '' };
  if (next.state !== upscale.apple.state || next.reason !== upscale.apple.reason) upscale.apple = next;
}

/// What `neuralChanged` saw last.
let neuralWas: string | null = null;
let neuralHad = false;

/// The networks came or went, or the engine's state is another one. On a pause the frame on screen was drawn before
/// the network was ready, and mpv asks for no other by itself.
function neuralChanged() {
  const now = neural.engine?.state ?? null;
  const ready = now === 'running' && neuralWas !== 'running';
  neuralWas = now;
  // Their DirectML came or went with them, which smooth motion may run on.
  if (neural.known && neural.library && neural.installed !== neuralHad) {
    neuralHad = neural.installed;
    // `deleteNeural` asks when it is through.
    if (!neural.removing) void lookForMotion();
  }
  if (!player.hasFile) return;
  void apply().then(() => {
    if (ready && player.paused && upscale.neuralChosen) return command('seek', ['0', 'relative+exact']);
  }).catch(() => {});
}

/// Another file or choice: mpv is asked again.
function forgetRefusal() {
  motionForgetRefusal();
  if (!neuralRefused) return;
  neuralRefused = false;
  neural.engine = null;
}

function tellNeural() {
  if (!sentNeural) return;
  const wanted = neuralWanted(toldWanted, upscale.ratio);
  if (wanted !== toldWanted) tellWanted((toldWanted = wanted));
  if (player.speed !== toldSpeed) neuralSpeed((toldSpeed = player.speed));
}

/// The filter found no graphics device to make an engine on: the one failure the host is not there to tell of.
async function refreshNeural() {
  if (!sentNeural || neural.engine) return;
  const refused = await getProperty(`vf-metadata/${NEURAL_LABEL}/refused`, 'string').catch(() => null);
  if (refused !== 'host' || !sentNeural || neural.engine) return;
  neural.engine = { state: 'failed', model: null, engines: 1, ms: null, error: null };
  void apply();
}

/// Started by the page; returns the stop.
export function initUpscaleDisplayWatch(): () => void {
  // Read here so that a new speed or size is told as it comes.
  const told = $effect.root(() => {
    $effect(() => {
      void [player.speed, upscale.ratio?.x, upscale.ratio?.y];
      tellNeural();
    });
    $effect(() => {
      void [player.speed, player.paused];
      tellMotion();
    });
    // The track list comes after the file: a second layer found there takes smooth motion out.
    $effect(() => {
      void [player.layeredVideo, player.tracksOf];
      if (player.hasFile) void apply();
    });
  });
  const timer = setInterval(() => {
    if (!player.hasFile) return;
    // The size too: a window moved from a 4K display to a 1080p one would keep making four times the pixels.
    const scaled = upscale.mode === 'rtx' || upscale.mode === 'intel';
    if (scaled || (upscale.hdr && upscale.caps.rtxHdr)) void refreshUpscaleDisplay();
    // The source's size and transfer reach this module through the page's `property` hook, which a mirror repaired
    // by `resyncState` does not call. Sends nothing when nothing changed.
    void apply();
    void refreshNeural();
    // The power cord may have come or gone.
    tellMotion();
    void watchMotion(`${upscale.mode} ${upscale.model} ${player.decoded.w}x${player.decoded.h}`);
  }, DISPLAY_POLL_MS);
  const apple = setInterval(() => {
    if (upscale.caps.apple) void refreshApple();
  }, APPLE_POLL_MS);
  return () => {
    clearInterval(timer);
    clearInterval(apple);
    told();
  };
}

/**
 * Give mpv the shader list the mode calls for on this source. `clr` then `append` rather than one `set`, which
 * splits its value on the platform's path separator.
 */
async function applyShader() {
  // The generative model waits for the frame's size: until then the list is empty.
  const shader = upscale.neuralChosen && !upscale.neuralOut ? null : shaderToSend(upscale.mode, upscale.model, player.decoded);
  // A demo's shader list is its own (demo.svelte.ts).
  if (demo.on) return;
  // The filter's output is RGB whether or not the driver then converts.
  const denoise = upscale.denoiseActive ? (upscale.hdrActive ? 'rgb' : 'yuv') : null;
  const files = shaderFiles(shader, denoise);
  const key = files.join('|');
  if (upscale.userShaders || !shaderDir || sent === key) return;
  sent = key;
  try {
    await command('change-list', ['glsl-shaders', 'clr', '']);
    for (const file of files) {
      await command('change-list', ['glsl-shaders', 'append', await join(shaderDir, file)]);
    }
    upscale.given = shader ?? (denoise ? 'denoise' : null);
  } catch (e) {
    sent = undefined;
    console.warn('upscaler: mpv refused the shader list:', e);
  }
}

/**
 * Give mpv the video-processor filter the mode and the HDR switch call for, and with the conversion the label of
 * its peak.
 */
async function applyFilter() {
  // A file whose size is not known yet keeps what the last one had, so a season of 480p episodes is never rebuilt
  // between two.
  const fits = upscale.mode === 'apple' ? upscale.appleFits : true;
  if (fits === null && sentFilter !== undefined) return;
  const filter = vppFilter(upscale.mode, upscale.hdrActive, upscale.systemScale, player.sourceTransfer, fits ?? true);
  const chain = vppChain(filter, vppPeakFilter(filter, upscale.hdrPeak));
  if (sentFilter === chain) return;
  // Nothing of ours was ever put in on a machine that has neither.
  if (sentFilter === undefined && !chain && !upscale.caps.rtx && !upscale.caps.intel && !upscale.caps.rtxHdr && !upscale.caps.apple) {
    sentFilter = null;
    return;
  }
  const prev = sentFilter;
  sentFilter = chain;
  try {
    // `add` appends, and smooth motion is to stay the last.
    if (chain && !prev) await motionStepAside();
    for (const args of vfCommands(prev, chain)) await command('vf', args);
  } catch (e) {
    sentFilter = undefined;
    console.warn('upscaler: mpv refused the video-processor filter:', e);
  }
}

/// Take the video-processor filter out, for `apply` to put in anew: mpv keeps the running one when the same is
/// added again.
function remakeFilter() {
  queue = queue.then(async () => {
    if (!sentFilter) return;
    try {
      // Or it would be made anew for the picture without the filter, and once more with it.
      await motionStepAside();
      for (const args of vfCommands(sentFilter, null)) await command('vf', args);
      sentFilter = null;
    } catch (e) {
      sentFilter = undefined;
      console.warn('upscaler: mpv kept the video-processor filter:', e);
    }
  });
}

/**
 * AnimeJaNai's filter, first in the chain: the frames it takes are the decoder's own. It stays in while the engine
 * says it is slow, since that is what says so, and passes the frames on. While the size is not known the last
 * file's answer stays.
 */
async function applyNeural() {
  const fits = neuralFits(player.decoded, player.sourceTransfer);
  if (!neuralRefused && fits === null && sentNeural !== false && upscale.neuralChosen && neural.installed) return;
  const on = upscale.neuralChosen && neural.installed && fits === 'ok' && !demo.on && !neuralRefused;
  if (on === sentNeural || (sentNeural === undefined && !neural.supported)) return;
  const before = sentNeural;
  sentNeural = on;
  try {
    if (on) {
      // What an attempt before this one ended with.
      neural.engine = null;
      toldWanted = neuralWanted(true, upscale.ratio);
      tellWanted(toldWanted);
      neuralSpeed((toldSpeed = player.speed));
    }
    await command('vf', on ? ['pre', NEURAL_FILTER] : ['remove', `@${NEURAL_LABEL}`]);
  } catch (e) {
    sentNeural = before;
    console.warn('upscaler: mpv refused the network filter:', e);
    if (on) {
      neuralRefused = true;
      neural.engine = { state: 'failed', model: null, engines: 1, ms: null, error: null };
      // The light shader stands in.
      return applyShader();
    }
  }
  if (!sentNeural && !neuralRefused) neural.engine = null;
}

/// One change at a time: a second one begun between the first's `clr` and its `append` would leave the first's
/// shader in the list while `sent` says the second's.
let queue: Promise<void> = Promise.resolve();

function apply(): Promise<void> {
  queue = queue.then(async () => {
    await applyShader();
    await applyNeural();
    await applyFilter();
    // Not while the networks are being deleted: smooth motion may run on their DirectML, and would hold it open.
    await applyMotion(demo.on || (neural.removing && neural.library));
  });
  return queue;
}

/**
 * Say so while mpv compiles the shader, inside the render call: under D3D11 the first run of ArtCNN is 12 s of FXC,
 * and the picture stands still while the sound plays. A compiled shader is kept on disk (`gpu-shader-cache-dir`),
 * so the long one is once on a machine. Nothing mpv says shows it, so the host times the render call itself
 * (`onRenderBusy`, render_watch.rs).
 */
export function initUpscaleWatch(): () => void {
  return onRenderBusy((since) => {
    upscale.renderBusySince = since;
  });
}

/// The decoder reported the frame's size or its transfer. From the page's `property` hook, on `video-params/w`,
/// `/h` and `/gamma`.
export function upscaleSourceChanged() {
  if (player.hasFile) void apply();
}

/// The widest first: the narrower records go only once what replaces them is kept.
function save(path: string) {
  const writes = upscaleWrites(upscale.scope, upscale.chosen, upscaleScopes(path).held);
  for (const scope of ['plugin', 'folder', 'file'] as const) {
    const value = writes[scope];
    if (value !== undefined && !writeUpscale(path, scope, value)) return;
  }
}

/// The file the mode and the scope on screen are of. mpv names the next one before it has loaded it, and a press
/// meanwhile must not be written for another file.
let shownFor: string | null = null;

/// Put this file's mode in force. Runs on `file-loaded`.
export function restoreUpscale() {
  const path = player.filePath;
  if (!path) return;
  shownFor = path;
  const s = upscaleScopes(path);
  const r = resolveUpscale(s.held);
  upscale.hasFolder = s.hasFolder;
  upscale.plugin = s.plugin;
  upscale.chosen = r.mode;
  upscale.scope = r.scope;
  forgetRefusal();
  void refreshUpscaleDisplay();
  void apply();
}

export function setUpscale(mode: UpscaleMode) {
  const path = player.filePath;
  if (!player.hasFile || !path || path !== shownFor) return;
  // The shader list is the viewer's own; a system upscaler is not a shader.
  if (upscale.userShaders && !isSystemMode(mode) && mode !== 'off') return;
  if (!upscale.offered.includes(mode)) return;
  upscale.chosen = mode;
  forgetRefusal();
  void apply();
  void refreshUpscaleApplied();
  save(path);
}

/// For every file.
export function setAnimeModel(model: AnimeModel) {
  // Against the choice, not what stands in for it on a machine that cannot run it.
  if (model === upscale.chosenModel || !upscale.models.includes(model)) return;
  upscale.chosenModel = model;
  store(MODEL_KEY, model);
  forgetRefusal();
  if (player.hasFile) void apply();
}

/// Smooth motion, for every file (`motion.svelte.ts`).
export function setMotion(on: boolean) {
  if (!motion.supported || on === motion.on) return;
  keepMotion(on);
  forgetRefusal();
  if (player.hasFile) void apply();
}

/// Delete AnimeJaNai from this machine; the light model stands in.
export function deleteNeural(): Promise<void> {
  return removeNeural(async () => {
    await apply();
    // Smooth motion may be running on their DirectML; it comes back after, where it can.
    const motionOut = !neural.library || (await motionStepAside());
    return !sentNeural && motionOut;
  }).then(lookForMotion);
}

/// For every file.
export function setRtxHdr(on: boolean) {
  if (!upscale.caps.rtxHdr || on === upscale.hdr) return;
  upscale.hdr = on;
  store(HDR_KEY, on ? '1' : '0');
  void refreshUpscaleDisplay();
  void refreshUpscaleApplied();
  if (player.hasFile) void apply();
}

/// For every file.
export function setDenoise(on: boolean) {
  if (on === upscale.denoise) return;
  upscale.denoise = on;
  store(DENOISE_KEY, on ? '1' : '0');
  if (player.hasFile) void apply();
}

/// Move the mode on screen to another scope.
export function setUpscaleScope(scope: UpscaleScope) {
  const path = player.filePath;
  if (!path || path !== shownFor || scope === upscale.scope) return;
  if (scope === 'folder' && !upscale.hasFolder) return;
  if (scope === 'plugin' && !upscale.plugin) return;
  upscale.scope = scope;
  save(path);
}

export function upscaleModeLabel(mode: UpscaleMode): string {
  return t(`upscale.${mode}`);
}

/// "×1,6" in the interface's own way of writing a decimal.
function factor(ratio: { x: number; y: number }): string {
  return Math.min(ratio.x, ratio.y).toLocaleString(locale(), { maximumFractionDigits: 1 });
}

/** What the panel says under a mode that is on: running and by how much, or why not. */
export function upscaleStatus(fullscreen: boolean): string {
  const mode = upscale.mode;
  if (mode === 'apple') return appleStatus();
  if (mode === 'rtx' || mode === 'intel') {
    if (isHdrTransfer(player.sourceTransfer)) return t('upscale.system_hdr_source');
    if (mode === 'rtx' && rtxTakes(player.decoded) === false) return t('upscale.rtx_size');
    if (!upscale.systemScale) return t('upscale.idle_screen');
    if (mode === 'rtx' && upscale.applied.rtx === false) return t(turnOnOffered('rtx') ? 'upscale.nvidia_off' : 'upscale.rtx_not_applied');
    return t(`upscale.${mode}_note`);
  }
  if (upscale.neuralChosen && !upscale.neuralOut) return neuralStatus(fullscreen);
  const ratio = upscale.ratio;
  if (upscale.engaged && ratio) return t('upscale.engaged', { ratio: factor(ratio) });
  return t(fullscreen ? 'upscale.idle_screen' : 'upscale.idle_window');
}

function neuralStatus(fullscreen: boolean): string {
  const state = neural.engine?.state;
  if (state === 'running') return t('upscale.neural_active');
  if (state === 'resting') return t(fullscreen ? 'upscale.idle_screen' : 'upscale.idle_window');
  return t('upscale.neural_starting');
}

/// The Apple mode's line: what the filter says, or why it was left out.
function appleStatus(): string {
  const max = upscale.caps.appleMax;
  const trc = player.sourceTransfer;
  if (trc === 'pq' || trc === 'hlg') return t('upscale.apple_hdr');
  if (upscale.appleFits === false && max) return t('upscale.apple_too_large', { size: `${max.w}×${max.h}` });
  const { state, reason } = upscale.apple;
  if (state === 'active') return t('upscale.apple_active');
  if (state === 'starting') return t('upscale.apple_starting');
  if (state === 'passthrough') {
    if (reason === 'hdr') return t('upscale.apple_hdr');
    if (reason === 'size' && max) return t('upscale.apple_too_large', { size: `${max.w}×${max.h}` });
    if (reason === 'format') return t('upscale.apple_format');
    return t('upscale.apple_failed');
  }
  return t('upscale.apple_note');
}

/// Said beside the status when the light model stands in for the chosen one.
export function upscaleNote(): string | null {
  if (upscale.neuralChosen) {
    const out = upscale.neuralOut;
    // The panel has their download in this place.
    if (!out || out === 'missing') return null;
    if (out === 'slow' && player.speed > 1) return t('upscale.neural_slow_speed');
    return t(`upscale.neural_${out}`);
  }
  return upscale.mode === 'anime' && upscale.model === 'detail' && upscale.shader === 'anime'
    ? t('upscale.detail_fallback')
    : null;
}

/// What the SDR-to-HDR row says under itself: converting, or why not.
export function rtxHdrStatus(): string | null {
  if (!upscale.hdr) return null;
  if (!upscale.display.hdrOutput) return t(upscale.display.hdrCapable ? 'upscale.hdr_needs_output' : 'upscale.hdr_needs_display');
  const trc = player.sourceTransfer;
  if (isHdrTransfer(trc)) return t('upscale.hdr_source_hdr');
  if (upscale.applied.rtxHdr === false) return t(turnOnOffered('rtxHdr') ? 'upscale.nvidia_off' : 'upscale.hdr_not_applied');
  return null;
}

/// The hotkey: the next mode, and a popup saying whether it runs.
export function cycleUpscale() {
  if (!player.hasFile) return;
  // With the shader list the viewer's own, the hotkey walks what is left.
  const offered = upscale.userShaders ? upscale.offered.filter((m) => m === 'off' || isSystemMode(m)) : upscale.offered;
  if (offered.length < 2) {
    showOsd(t('upscale.title'), { sub: t('upscale.user_conf') });
    return;
  }
  setUpscale(nextUpscale(upscale.mode, offered));
  const label = upscaleModeLabel(upscale.mode);
  const idle = !!upscale.shader && !upscale.engaged;
  showOsd(t('upscale.title'), { sub: idle ? t('upscale.osd_idle', { mode: label }) : label });
}
