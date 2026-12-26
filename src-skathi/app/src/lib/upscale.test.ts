/**
 * Which upscaler a file opens with, where a change is written, and what mpv is sent. The option outlives
 * `loadfile`: a shader may be left running into the next film.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[][] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: string[]) => {
    calls.push([name, ...args]);
    if (net.refused && name === 'vf' && (args[0] === 'pre' || args[1].includes('fpmotion'))) throw new Error('refused');
  }),
  getProperty: vi.fn(async (name: string) => (name === 'target-colorspace-hint' ? machine.hint : null)),
  setProperty: vi.fn(async () => undefined),
}));
/// What the host says the driver and the display have; a test sets it before `initUpscale`.
const machine = {
  caps: { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null } as SystemUpscalers,
  display: { supported: false, enabled: false },
  hint: 'auto',
  applied: { rtx: null as boolean | null, rtxHdr: null as boolean | null, rtxHdrPeak: null as number | null, canTurnOn: false },
  turnOn: async (_: string) => false,
};
vi.mock('$host/system', async (orig) => ({
  ...(await orig<typeof import('$host/system')>()),
  systemUpscalers: vi.fn(async () => machine.caps),
  hdrStatus: vi.fn(async () => machine.display),
  systemUpscalersActive: vi.fn(async () => machine.applied),
  systemUpscalerTurnOn: vi.fn((kind: string) => machine.turnOn(kind)),
}));
/// The networks' host: what it has, what it was told, and the way to say its state.
const net = {
  info: { supported: false, installed: false, bytes: 3_925_191, library: false },
  told: [] as unknown[],
  /// This libmpv has the filter that adds frames.
  motion: false,
  /// mpv does not take the filter.
  refused: false,
  remove: async (): Promise<string | null> => {
    net.info = { ...net.info, installed: false };
    return null;
  },
  say: (_: unknown) => {},
  install: async () => {
    net.info = { ...net.info, installed: true };
  },
};
vi.mock('$host/neural', () => ({
  neuralInfo: async () => net.info,
  neuralInstall: () => net.install(),
  neuralCancel: () => {},
  neuralRemove: () => net.remove(),
  neuralSpeed: (v: number) => net.told.push(['speed', v]),
  neuralWanted: (v: boolean) => net.told.push(['wanted', v]),
  onNeuralProgress: () => () => {},
  motionSupported: async () => net.motion,
  motionState: () => null,
  motionShow: (speed: number, still: boolean) => net.told.push(['motion', speed, still]),
  onMotionState: () => () => {},
  onNeuralState: (f: (s: unknown) => void) => {
    net.say = f;
    return () => {};
  },
}));
vi.mock('$host/window', async (orig) => ({
  ...(await orig<typeof import('$host/window')>()),
  currentMonitor: vi.fn(async () => ({ size: { width: 3840, height: 2160 } })),
}));
vi.mock('$host/paths', async (orig) => ({
  ...(await orig<typeof import('$host/paths')>()),
  join: vi.fn(async (...p: string[]) => p.join('/')),
}));

import { flushSync } from 'svelte';
import { installNeural, neural } from './neural.svelte';
import type { SystemUpscalers } from './upscale-plan';
import { t } from './i18n.svelte';
import { renderBusy } from '$host/mpv';
import { demo } from './demo.svelte';
import { clearHistory, history, purgePluginHistory, rememberTrack, upscaleScopes } from './history.svelte';
import { addPluginSource, pluginRef, setActivePlugins } from './plugins/sources';
import { BEGINNING } from './plugins/resume-decision';
import { player } from './player.svelte';
import {
  cycleUpscale,
  deleteNeural,
  initUpscale,
  initUpscaleWatch,
  refreshUpscaleApplied,
  refreshUpscaleDisplay,
  restoreUpscale,
  rtxHdrStatus,
  setAnimeModel,
  setMotion,
  setRtxHdr,
  setUpscale,
  setUpscaleScope,
  turnOnInDriver,
  turnOnOffered,
  upscale,
  upscaleNote,
  upscaleSourceChanged,
  upscaleStatus,
} from './upscale.svelte';

import { keepMotion, motion } from './motion.svelte';

const A = '/Films/Show/e01.mkv';
const B = '/Films/Show/e02.mkv';
const OTHER = '/Films/Other/film.mkv';

/// Lets the sends, which await `join`, land.
const settle = () => new Promise((r) => setTimeout(r, 0));

async function open(path: string) {
  player.filePath = path;
  player.filename = path.split('/').pop() ?? null;
  // Its tracks read, as they are a beat after the file: smooth motion waits for them.
  player.tracksOf = path;
  restoreUpscale();
  await settle();
}

/// The shader list the last send left mpv with.
function shaders(): string[] {
  let list: string[] = [];
  for (const [name, , op, value] of calls) if (name === 'change-list') list = op === 'clr' ? [] : [...list, value];
  return list;
}

/// mpv's filter list as the sends left it, as mpv keeps a labeled one: `add` replaces the filter carrying a label
/// in place or appends, `remove` drops the labels named. Null for an empty list.
function filter(): string | null {
  return filterSteps().at(-1) ?? null;
}

/// The list after each `vf` command, so a test can see every moment of it.
function filterSteps(): (string | null)[] {
  let list: string[] = [];
  const steps: (string | null)[] = [];
  const label = (f: string) => f.slice(0, f.indexOf(':'));
  for (const [name, op, value] of calls) {
    if (name !== 'vf') continue;
    const items = value.split(',');
    if (op === 'add') {
      for (const f of items) {
        const i = list.findIndex((g) => label(g) === label(f));
        list = i >= 0 ? list.map((g, j) => (j === i ? f : g)) : [...list, f];
      }
    } else list = list.filter((g) => !items.includes(label(g)));
    steps.push(list.length ? list.join(',') : null);
  }
  return steps;
}

/// A machine with an RTX card on an HDR display, with Windows HDR on.
const VSR = '@fpvpp:d3d11vpp=scale=3:scaling-mode=nvidia';
const PEAK = '@fpvppmax:format=max-luma=650';
const VSR_HDR = `@fpvpp:d3d11vpp=scale=3:scaling-mode=nvidia:nvidia-true-hdr,${PEAK}`;
const HDR_ONLY = `@fpvpp:d3d11vpp=nvidia-true-hdr,${PEAK}`;

/// …on a 4K display, playing 720p.
async function rtxMachine() {
  player.decoded = { w: 1280, h: 720, dw: 1280, dh: 720, rotate: 0 };
  machine.caps = { rtx: true, rtxHdr: true, intel: false, apple: false, appleMax: null };
  machine.display = { supported: true, enabled: true };
  initUpscale('/res/shaders');
  await settle();
  await settle();
  calls.length = 0;
}

beforeEach(async () => {
  localStorage.clear();
  history.prefs = { enabled: true, excluded: [] };
  player.filePath = null;
  player.filename = null;
  player.decoded = { w: 0, h: 0, dw: 0, dh: 0, rotate: 0 };
  player.sourceTransfer = 'bt.1886';
  player.voRotate = 0;
  machine.caps = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
  machine.display = { supported: false, enabled: false };
  machine.hint = 'auto';
  machine.applied = { rtx: null, rtxHdr: null, rtxHdrPeak: null, canTurnOn: false };
  upscale.applied = { rtx: null, rtxHdr: null };
  upscale.hdrPeak = null;
  upscale.canTurnOn = false;
  upscale.turnOnFailed = { rtx: false, rtxHdr: false };
  upscale.display = { hdrCapable: false, hdrOutput: false, w: 0, h: 0 };
  upscale.hdr = false;
  upscale.chosenModel = 'fast';
  net.info = { ...net.info, supported: false, installed: false };
  net.refused = false;
  net.motion = false;
  keepMotion(false);
  neural.engine = null;
  initUpscale('/res/shaders');
  await settle();
  calls.length = 0;
  await open(OTHER);
});

describe('the upscaler', () => {
  it('stays with the file by default', async () => {
    await open(A);
    expect(upscale.scope).toBe('file');
    setUpscale('video');
    await settle();
    expect(shaders()).toEqual(['/res/shaders/ArtCNN_C4F16_DS.glsl']);
    await open(B);
    expect(upscale.mode).toBe('off');
    expect(shaders()).toEqual([]);
    await open(A);
    expect(upscale.mode).toBe('video');
  });

  it('covers a season once moved to the playlist', async () => {
    await open(A);
    setUpscale('anime');
    setUpscaleScope('folder');
    expect(upscaleScopes(A).held).toMatchObject({ file: null, folder: 'anime' });
    await open(B);
    expect(upscale).toMatchObject({ mode: 'anime', scope: 'folder' });
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_CNN_x2_M.glsl']);
    await open(OTHER);
    expect(upscale.mode).toBe('off');
  });

  it('lets one episode opt out of its playlist', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await open(B);
    setUpscaleScope('file');
    setUpscale('off');
    expect(upscaleScopes(B).held).toMatchObject({ file: 'off', folder: 'video' });
    await open(A);
    expect(upscale.mode).toBe('video');
    await open(B);
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file' });
  });

  it('replaces what the playlist held when moved there', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await open(B);
    setUpscaleScope('file');
    setUpscale('anime');
    setUpscaleScope('folder');
    expect(upscaleScopes(B).held).toMatchObject({ file: null, folder: 'anime' });
    await open(A);
    expect(upscale.mode).toBe('anime');
  });

  it('sends nothing when the next file plays with the same mode', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('folder');
    await settle();
    calls.length = 0;
    await open(B);
    expect(calls).toEqual([]);
  });

  it('keeps nothing for a link’s missing playlist', async () => {
    const url = 'https://example.com/v.mp4';
    await open(url);
    expect(upscale.hasFolder).toBe(false);
    setUpscaleScope('folder');
    expect(upscale.scope).toBe('file');
  });

  it('waits for the size with the generative model, stands in with the light one above 720p, and re-decides', async () => {
    await open(A);
    setUpscale('anime');
    setAnimeModel('detail');
    await settle();
    // Held until the decoder says the size: nothing compiles against 0x0.
    expect(shaders()).toEqual([]);
    player.decoded = { w: 1920, h: 1080, dw: 1920, dh: 1080, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(upscale.mode).toBe('anime');
    expect(upscaleNote()).not.toBeNull();
    player.decoded = { w: 854, h: 480, dw: 854, dh: 480, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_GAN_x2_M.glsl']);
    expect(upscaleNote()).toBeNull();
  });

  it('keeps the anime model for every file, apart from the mode', async () => {
    await open(A);
    setUpscale('anime');
    setAnimeModel('detail');
    expect(localStorage.getItem('frameplayer.upscale.animeModel')).toBe('detail');
    // The record names the mode only: the model is the player's.
    expect(upscaleScopes(A).held.file).toBe('anime');
    player.decoded = { w: 854, h: 480, dw: 854, dh: 480, rotate: 0 };
    await open(OTHER);
    setUpscale('anime');
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_GAN_x2_M.glsl']);
  });

  it('opens a record of the old generative mode as anime', async () => {
    localStorage.setItem('frameplayer.tracks', JSON.stringify({ [A]: { upscale: 'strong', ts: 1 } }));
    expect(upscaleScopes(A).held.file).toBe('anime');
  });
});

describe('the driver’s own upscaler', () => {
  it('is not offered, and not sent, on a machine without one', async () => {
    await open(A);
    expect(upscale.offered).toEqual(['off', 'video', 'anime']);
    setUpscale('rtx');
    await settle();
    expect(upscale.mode).toBe('off');
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
  });

  it('is a filter in place of the shaders, and leaves with the mode', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('video');
    await settle();
    setUpscale('rtx');
    await settle();
    expect(shaders()).toEqual([]);
    expect(filter()).toBe(VSR);
    // `vf` outlives `loadfile`: the next file, which has no record, gets it taken out.
    await open(OTHER);
    expect(filter()).toBeNull();
    await open(A);
    expect(filter()).toBe(VSR);
  });

  it('plays a record made on a machine that had it with nothing here', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    upscale.caps = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
    await open(A);
    expect(upscale.chosen).toBe('rtx');
    expect(upscale.mode).toBe('off');
    expect(filter()).toBeNull();
    expect(upscaleScopes(A).held.file).toBe('rtx');
  });

  it('stays in reach beside shaders set in mpv.conf, which the shader modes are not', async () => {
    await rtxMachine();
    await open(A);
    upscale.userShaders = true;
    setUpscale('video');
    expect(upscale.mode).toBe('off');
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR);
    expect(shaders()).toEqual([]);
    upscale.userShaders = false;
  });
});

describe('the driver’s own upscaler and the source', () => {
  it('stays out for a source as large as the display, and for an HDR one', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR);
    player.decoded = { w: 3840, h: 2160, dw: 3840, dh: 2160, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    player.decoded = { w: 1280, h: 720, dw: 1280, dh: 720, rotate: 0 };
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscale.mode).toBe('rtx');
  });
});

describe('a driver that accepts and does nothing', () => {
  it('is told from the host’s test frame, and the panel says how to switch it on', async () => {
    await rtxMachine();
    await open(A);
    machine.applied = { rtx: false, rtxHdr: false, rtxHdrPeak: 650, canTurnOn: false };
    setUpscale('rtx');
    setRtxHdr(true);
    await settle();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_not_applied'));
    expect(rtxHdrStatus()).toBe(t('upscale.hdr_not_applied'));
    // Switched on in the NVIDIA app meanwhile: the next look (the panel opening) clears it.
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 650, canTurnOn: false };
    await refreshUpscaleApplied();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_note'));
    expect(rtxHdrStatus()).toBeNull();
  });

  it('says nothing while the host cannot tell', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    await settle();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_note'));
  });
});

describe('turning them on in the driver', () => {
  const off = { rtx: false, rtxHdr: false, rtxHdrPeak: 650, canTurnOn: true };

  async function switchedOff() {
    await rtxMachine();
    await open(A);
    machine.applied = off;
    setUpscale('rtx');
    await settle();
    await settle();
    calls.length = 0;
  }

  it('is offered, and the running filter is made anew once the driver applies it', async () => {
    await switchedOff();
    expect(upscaleStatus(false)).toBe(t('upscale.nvidia_off'));
    machine.turnOn = async (kind) => {
      machine.applied = { ...off, [kind]: true };
      return true;
    };
    await turnOnInDriver('rtx');
    await settle();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_note'));
    expect(calls.filter(([c]) => c === 'vf')).toEqual([
      ['vf', 'remove', '@fpvpp'],
      ['vf', 'add', VSR],
    ]);
    expect(upscale.turningOn).toBe(false);
  });

  it('leaves the way through the NVIDIA app when it could not, or when nothing changed after a yes', async () => {
    for (const said of [false, true]) {
      upscale.turnOnFailed = { rtx: false, rtxHdr: false };
      await switchedOff();
      machine.turnOn = async () => said;
      await turnOnInDriver('rtx');
      expect(turnOnOffered('rtx')).toBe(false);
      expect(upscaleStatus(false)).toBe(t('upscale.rtx_not_applied'));
      expect(calls).toEqual([]);
    }
  });

  it('does not count an answer nobody took, nor one switch for the other', async () => {
    await switchedOff();
    machine.turnOn = async () => {
      machine.applied = { ...off, rtx: true };
      // Chosen away while the driver was asked.
      setUpscale('off');
      return true;
    };
    await turnOnInDriver('rtx');
    expect(upscale.turnOnFailed).toEqual({ rtx: false, rtxHdr: false });
    await switchedOff();
    machine.turnOn = async () => false;
    await turnOnInDriver('rtx');
    expect(upscale.turnOnFailed).toEqual({ rtx: true, rtxHdr: false });
    // Turned on in the NVIDIA app after all.
    machine.applied = { ...off, rtx: true };
    await refreshUpscaleApplied();
    expect(upscale.turnOnFailed.rtx).toBe(false);
  });

  it('is not offered where the host has no way', async () => {
    await switchedOff();
    machine.applied = { ...off, canTurnOn: false };
    await refreshUpscaleApplied();
    expect(upscaleStatus(false)).toBe(t('upscale.rtx_not_applied'));
  });
});

/// A Mac whose libmpv carries `vtsuperres`, on macOS 26 (960x960 at most).
async function appleMachine() {
  machine.caps = { rtx: false, rtxHdr: false, intel: false, apple: true, appleMax: { w: 960, h: 960 } };
  initUpscale('/res/shaders');
  await settle();
  await settle();
  calls.length = 0;
}

const SIZE = (w: number, h: number) => ({ w, h, dw: w, dh: h, rotate: 0 });

describe('VideoToolbox’s scaler', () => {
  it('is our filter for a source it takes, and a season keeps it between episodes', async () => {
    await appleMachine();
    player.decoded = SIZE(854, 480);
    await open(A);
    setUpscale('apple');
    setUpscaleScope('folder');
    await settle();
    expect(filter()).toBe('@fpvpp:vtsuperres');
    expect(shaders()).toEqual([]);
    // The next episode, before its size is known: the filter is left as it is.
    calls.length = 0;
    player.decoded = SIZE(0, 0);
    await open(B);
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
    player.decoded = SIZE(854, 480);
    upscaleSourceChanged();
    await settle();
    expect(calls.filter(([name]) => name === 'vf')).toEqual([]);
  });

  it('steps aside above its limit and for HDR, and says why', async () => {
    await appleMachine();
    player.decoded = SIZE(854, 480);
    await open(A);
    setUpscale('apple');
    await settle();
    expect(filter()).toBe('@fpvpp:vtsuperres');
    player.decoded = SIZE(1280, 720);
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscaleStatus(false)).toBe(t('upscale.apple_too_large', { size: '960×960' }));
    player.decoded = SIZE(854, 480);
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(upscaleStatus(false)).toBe(t('upscale.apple_hdr'));
  });
});

describe('SDR to HDR', () => {
  it('converts an SDR file for every file, with or without an upscaler', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    expect(upscale.hdrActive).toBe(true);
    expect(filter()).toBe(HDR_ONLY);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR_HDR);
    await open(OTHER);
    expect(filter()).toBe(HDR_ONLY);
    expect(localStorage.getItem('frameplayer.upscale.rtxHdr')).toBe('1');
  });

  it('steps aside for a file that is HDR already, and says so', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(filter()).toBeNull();
    expect(rtxHdrStatus()).not.toBeNull();
  });

  it('follows the display: out while Windows HDR is off or the output is set to SDR', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    machine.display = { supported: true, enabled: false };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBeNull();
    expect(rtxHdrStatus()).not.toBeNull();
    machine.display = { supported: true, enabled: true };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBe(HDR_ONLY);
    machine.hint = 'no';
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBeNull();
  });

  it('cannot be switched on where the driver lacks it', async () => {
    await open(A);
    setRtxHdr(true);
    expect(upscale.hdr).toBe(false);
  });
});

describe('the converted picture’s peak', () => {
  it('is labeled with the driver’s own peak, and relabeled when the setting changes', async () => {
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 800, canTurnOn: false };
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    await settle();
    expect(upscale.hdrPeak).toBe(800);
    expect(filter()).toBe('@fpvpp:d3d11vpp=nvidia-true-hdr,@fpvppmax:format=max-luma=800');
    // The slider moved in the NVIDIA app: the next look (the panel opening) relabels.
    machine.applied = { rtx: true, rtxHdr: true, rtxHdrPeak: 600, canTurnOn: false };
    calls.length = 0;
    await refreshUpscaleApplied();
    await settle();
    expect(calls).toEqual([['vf', 'add', '@fpvpp:d3d11vpp=nvidia-true-hdr,@fpvppmax:format=max-luma=600']]);
    // The same answer again sends nothing.
    calls.length = 0;
    await refreshUpscaleApplied();
    await settle();
    expect(calls).toEqual([]);
  });

  it('leaves with the conversion, and before it, whatever stays', async () => {
    await rtxMachine();
    await open(A);
    setUpscale('rtx');
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(VSR_HDR);
    calls.length = 0;
    setRtxHdr(false);
    await settle();
    // Never a moment with the label and no conversion.
    expect(calls).toEqual([
      ['vf', 'remove', '@fpvppmax'],
      ['vf', 'add', VSR],
    ]);
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(VSR_HDR);
    calls.length = 0;
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(calls).toEqual([
      ['vf', 'remove', '@fpvppmax'],
      ['vf', 'remove', '@fpvpp'],
    ]);
    expect(filter()).toBeNull();
  });

  it('goes with the conversion into the next file, and is never there without it', async () => {
    await rtxMachine();
    await open(A);
    setRtxHdr(true);
    await settle();
    expect(filter()).toBe(HDR_ONLY);
    await open(B);
    expect(filter()).toBe(HDR_ONLY);
    setUpscale('rtx');
    await settle();
    expect(filter()).toBe(VSR_HDR);
    machine.display = { supported: true, enabled: false };
    await refreshUpscaleDisplay();
    await settle();
    expect(filter()).toBe(VSR);
    for (const step of filterSteps()) if (step?.includes('@fpvppmax')) expect(step).toMatch(/nvidia-true-hdr,@fpvppmax:/);
  });
});

describe('the plate while a shader compiles', () => {
  let stop: () => void;
  beforeEach(() => {
    stop = initUpscaleWatch();
  });
  const done = () => {
    renderBusy.emit(0);
    stop();
  };

  it('follows the host: up for a long render with our shader in, down when it returns', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    expect(upscale.preparingSince).toBe(0);
    renderBusy.emit(12345);
    flushSync();
    expect(upscale.preparingSince).toBe(12345);
    renderBusy.emit(0);
    flushSync();
    expect(upscale.preparingSince).toBe(0);
    // A later compile (a resize, fullscreen) shows it again.
    renderBusy.emit(23456);
    expect(upscale.preparingSince).toBe(23456);
    done();
  });

  it('stays down for a long render with no shader of ours in mpv’s list', async () => {
    await open(A);
    setUpscale('off');
    await settle();
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
    done();
  });

  it('stays down for a demo’s shaders', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    demo.on = true;
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
    demo.on = false;
    expect(upscale.preparingSince).toBe(12345);
    done();
  });

  it('stops listening when the watch ends', async () => {
    await open(A);
    setUpscale('video');
    await settle();
    stop();
    renderBusy.emit(12345);
    expect(upscale.preparingSince).toBe(0);
  });
});

describe('everything from a plugin', () => {
  const STORE = 'frameplayer.upscale.plugin';
  const SHELF = 'org.example.shelf';
  let opened = 0;

  /// A film a plugin opened, playing: each opening has an address of its own.
  async function film(key: string, group = '', plugin = SHELF): Promise<string> {
    const url = `http://192.168.1.20:8420/${key}.mkv#fp-film-${++opened}`;
    addPluginSource({
      plugin, source: 'home', key, group, url, title: key, session: opened, options: '',
      start: BEGINNING, audio: null, subtitle: null,
    });
    await open(url);
    return url;
  }
  const kept = () => JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, { upscale: string }>;

  beforeEach(() => setActivePlugins([SHELF, 'org.example.other']));

  it('starts a new series with the plugin’s mode, and nothing else with it', async () => {
    await film('a1', 'series-a');
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file', plugin: SHELF, hasFolder: true });
    setUpscale('anime');
    setUpscaleScope('plugin');
    await film('a2', 'series-a');
    expect(upscale).toMatchObject({ mode: 'anime', scope: 'plugin' });
    await film('b1', 'series-b');
    expect(upscale).toMatchObject({ mode: 'anime', scope: 'plugin' });
    await settle();
    expect(shaders()).toEqual(['/res/shaders/Anime4K_Upscale_CNN_x2_M.glsl']);
    await open(A);
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file', plugin: null });
    expect(shaders()).toEqual([]);
    await open('https://example.com/v.mp4');
    expect(upscale).toMatchObject({ mode: 'off', plugin: null });
    await film('a1', 'series-a', 'org.example.other');
    expect(upscale).toMatchObject({ mode: 'off', plugin: 'org.example.other' });
  });

  it('is not a scope of a local file', async () => {
    await open(A);
    setUpscale('video');
    setUpscaleScope('plugin');
    expect(upscale.scope).toBe('file');
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it('gives way to Off for one series and for one film', async () => {
    await film('a1', 'series-a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    await film('b1', 'series-b');
    setUpscaleScope('folder');
    setUpscale('off');
    expect(upscaleScopes(player.filePath as string).held).toEqual({ file: null, folder: 'off', plugin: 'anime' });
    await film('b2', 'series-b');
    expect(upscale).toMatchObject({ mode: 'off', scope: 'folder' });
    await film('a3', 'series-a');
    setUpscaleScope('file');
    setUpscale('off');
    await film('a3', 'series-a');
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file' });
    await film('a4', 'series-a');
    expect(upscale).toMatchObject({ mode: 'anime', scope: 'plugin' });
  });

  it('has the film and the plugin alone without a group', async () => {
    await film('one');
    expect(upscale.hasFolder).toBe(false);
    setUpscaleScope('folder');
    expect(upscale.scope).toBe('file');
    setUpscale('video');
    setUpscaleScope('plugin');
    await film('two');
    expect(upscale).toMatchObject({ mode: 'video', scope: 'plugin' });
    setUpscaleScope('file');
    setUpscale('off');
    await film('two');
    expect(upscale).toMatchObject({ mode: 'off', scope: 'file' });
  });

  it('is what the hotkey changes while it is the scope on screen', async () => {
    await film('a1', 'series-a');
    setUpscale('video');
    setUpscaleScope('plugin');
    await film('b1', 'series-b');
    cycleUpscale();
    expect(upscaleScopes(player.filePath as string).held).toEqual({ file: null, folder: null, plugin: 'anime' });
    cycleUpscale();
    expect(upscale.mode).toBe('off');
    expect(kept()).toEqual({});
  });

  it('plays a mode this machine lacks with nothing, and keeps the record', async () => {
    await rtxMachine();
    await film('a1', 'series-a');
    setUpscale('rtx');
    setUpscaleScope('plugin');
    upscale.caps = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
    await film('b1', 'series-b');
    expect(upscale).toMatchObject({ chosen: 'rtx', mode: 'off', scope: 'plugin' });
    expect(filter()).toBeNull();
    expect(kept()).toMatchObject({ 'plugin://org.example.shelf/': { upscale: 'rtx' } });
  });

  it('outlives two hundred other playlists', async () => {
    await film('a1', 'series-a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    for (let i = 0; i < 210; i++) rememberTrack(`/Films/${i}/a.mkv`, 'audio', 'no');
    await film('b1', 'series-b');
    expect(upscale.mode).toBe('anime');
  });

  it('writes nothing for a film mpv names before it has loaded it', async () => {
    await film('a1', 'a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    const shown = player.filePath;
    await film('b1', 'b', 'org.example.other');
    const next = player.filePath;
    player.filePath = shown;
    restoreUpscale();
    // The next film's path is here, its mode and scope are not yet.
    player.filePath = next;
    setUpscale('video');
    setUpscaleScope('file');
    expect(kept()).toEqual({ 'plugin://org.example.shelf/': expect.objectContaining({ upscale: 'anime' }) });
    expect(upscaleScopes(next as string).held).toEqual({ file: null, folder: null, plugin: null });
  });

  it('keeps the narrower choice when the plugin’s cannot be written', async () => {
    await film('a1', 'a');
    setUpscale('anime');
    const real = localStorage.setItem.bind(localStorage);
    const refusing = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === STORE) throw new Error('full');
      real(key, value);
    });
    setUpscaleScope('plugin');
    refusing.mockRestore();
    expect(upscaleScopes(player.filePath as string).held).toEqual({ file: 'anime', folder: null, plugin: null });
  });

  it('goes with its plugin, and another plugin’s stays', async () => {
    await film('x', '', 'org.example.shelf2');
    setUpscale('video');
    setUpscaleScope('plugin');
    const url = await film('a1', 'series-a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    expect(purgePluginHistory(SHELF)).toBe(true);
    expect(Object.keys(kept())).toEqual(['plugin://org.example.shelf2/']);
    // The film still on screen writes nothing back.
    setUpscale('video');
    expect(upscaleScopes(url)).toMatchObject({ held: { file: null, folder: null, plugin: null }, plugin: null });
    expect(Object.keys(kept())).toEqual(['plugin://org.example.shelf2/']);
  });

  it('is neither written nor used with the history off, and goes when it is cleared', async () => {
    await film('a1', 'series-a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    history.prefs.enabled = false;
    await film('b1', 'series-b');
    expect(upscale.mode).toBe('off');
    setUpscale('video');
    setUpscaleScope('plugin');
    expect(kept()).toMatchObject({ [`plugin://${SHELF}/`]: { upscale: 'anime' } });
    history.prefs.enabled = true;
    await clearHistory();
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it('files no address, and is no film’s reference', async () => {
    const url = await film('a1', 'series-a');
    setUpscale('anime');
    setUpscaleScope('plugin');
    expect(Object.keys(kept())).not.toContain(pluginRef({ plugin: SHELF, source: 'home', key: 'a1' }));
    expect(localStorage.getItem(STORE)).not.toContain(new URL(url).host);
  });
});

describe('AnimeJaNai', () => {
  const vf = () => calls.filter((c) => c[0] === 'vf').map((c) => c.slice(1).join(' '));
  const shaders = () => calls.filter((c) => c[2] === 'append').map((c) => c[3].split('/').pop());
  const says = async (state: string) => {
    net.say({ state, model: 'performance', engines: 1, ms: 20, error: null });
    await settle();
  };
  async function here(installed: boolean) {
    net.info = { ...net.info, supported: true, installed };
    initUpscale('/res/shaders');
    await settle();
    player.decoded = { w: 1280, h: 720, dw: 1280, dh: 720, rotate: 0 };
    player.sourceTransfer = 'bt.1886';
    await open(A);
    calls.length = 0;
  }

  it('is not offered where the host cannot run it, whatever was chosen elsewhere', async () => {
    upscale.chosenModel = 'neural';
    expect(upscale.models).toEqual(['fast', 'detail']);
    expect(upscale.model).toBe('fast');
  });

  it('leaves the light model in until it is downloaded, and then takes over by itself', async () => {
    await here(false);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    expect(upscale.neuralOut).toBe('missing');
    expect(shaders()).toEqual(['Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(vf()).toEqual([]);
    calls.length = 0;
    await installNeural();
    await settle();
    expect(vf()).toEqual(['pre @fpneural:fphost']);
    expect(shaders()).toEqual([]);
    expect(calls.some((c) => c[2] === 'clr')).toBe(true);
    expect(upscaleStatus(false)).toBe(t('upscale.neural_starting'));
    await says('running');
    expect(upscaleStatus(false)).toBe(t('upscale.neural_active'));
    expect(upscaleNote()).toBeNull();
  });

  it('gives way to the light model when the machine is too slow, and says so', async () => {
    await here(true);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    expect(shaders()).toEqual([]);
    calls.length = 0;
    await says('slow');
    expect(shaders()).toEqual(['Anime4K_Upscale_CNN_x2_M.glsl']);
    // The filter is what says so: it stays.
    expect(vf()).toEqual([]);
    expect(upscaleNote()).toBe(t('upscale.neural_slow'));
  });

  it('gives way to the light model for a format the filter does not take', async () => {
    await here(true);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    await says('format');
    expect(shaders()).toEqual(['Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(upscaleNote()).toBe(t('upscale.neural_format'));
  });

  it('draws the frame on screen again when it is ready on a pause', async () => {
    await here(true);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    player.paused = true;
    await says('preparing');
    await says('running');
    expect(calls).toContainEqual(['seek', '0', 'relative+exact']);
    calls.length = 0;
    await says('running');
    expect(calls).toEqual([]);
    player.paused = false;
  });

  it('is out for HDR and for a film past 1080p, and comes back with the next one', async () => {
    await here(true);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    player.sourceTransfer = 'pq';
    upscaleSourceChanged();
    await settle();
    expect(vf()).toEqual(['pre @fpneural:fphost', 'remove @fpneural']);
    expect(upscaleNote()).toBe(t('upscale.neural_hdr'));
    player.sourceTransfer = 'bt.1886';
    player.decoded = { w: 3840, h: 2160, dw: 3840, dh: 2160, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(upscaleNote()).toBe(t('upscale.neural_size'));
    expect(vf()).toHaveLength(2);
    player.decoded = { w: 1920, h: 1080, dw: 1920, dh: 1080, rotate: 0 };
    upscaleSourceChanged();
    await settle();
    expect(vf().at(-1)).toBe('pre @fpneural:fphost');
  });

  it('is waited for while the host has not said whether it can run it', async () => {
    neural.known = false;
    neural.supported = false;
    upscale.chosenModel = 'neural';
    setUpscale('anime');
    await settle();
    expect(shaders()).toEqual([]);
    await here(false);
    setUpscale('anime');
    expect(upscale.shader).toBe('anime');
  });

  it('is taken out of a new mpv that was given the list of the one before', async () => {
    await here(true);
    initUpscale('/res/shaders');
    await settle();
    expect(vf()).toContain('remove @fpneural');
  });

  it('is taken out before its files are deleted', async () => {
    await here(true);
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    calls.length = 0;
    await deleteNeural();
    expect(vf()).toEqual(['remove @fpneural']);
    expect(shaders()).toEqual(['Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(neural.installed).toBe(false);
  });

  it('keeps smooth motion out until their files are gone, and asks about it again when they are back', async () => {
    net.motion = true;
    net.info = { ...net.info, library: true };
    await here(true);
    setMotion(true);
    await settle();
    expect(vf()).toContain('add @fpmotion:fpmotion');
    const real = net.remove;
    let end = () => {};
    net.remove = () => new Promise((r) => (end = () => r(real())));
    calls.length = 0;
    const gone = deleteNeural();
    await settle();
    expect(vf()).toContain('remove @fpmotion');
    calls.length = 0;
    // Anything that has the filters looked at again.
    net.say(null);
    await settle();
    expect(vf()).toEqual([]);
    net.motion = false;
    end();
    await gone;
    await settle();
    expect(motion.supported).toBe(false);
    net.remove = real;
    net.motion = true;
    await installNeural();
    await settle();
    expect(motion.supported).toBe(true);
    expect(vf()).toContain('add @fpmotion:fpmotion');
    keepMotion(false);
    net.motion = false;
    net.info = { ...net.info, library: false };
  });

  it('gives way to the light model when mpv does not take the filter, and is asked again for the next file', async () => {
    await here(true);
    net.refused = true;
    setUpscale('anime');
    setAnimeModel('neural');
    await settle();
    expect(shaders()).toEqual(['Anime4K_Upscale_CNN_x2_M.glsl']);
    expect(upscaleNote()).toBe(t('upscale.neural_failed'));
    calls.length = 0;
    upscaleSourceChanged();
    await settle();
    expect(vf()).toEqual([]);
    net.refused = false;
    await open(A);
    expect(vf()).toEqual(['pre @fpneural:fphost']);
    expect(shaders()).toEqual([]);
    expect(upscaleStatus(false)).toBe(t('upscale.neural_starting'));
  });

  it('is given up for good by choosing the model that stands in for it', async () => {
    await here(false);
    neural.supported = false;
    upscale.chosenModel = 'neural';
    setAnimeModel('fast');
    expect(upscale.chosenModel).toBe('fast');
  });

  it('is not downloaded while it is being deleted, and what is left can be deleted again', async () => {
    await here(true);
    const real = net.remove;
    let end = (_: string | null) => {};
    net.remove = () => new Promise((r) => (end = r));
    const first = deleteNeural();
    await settle();
    expect(neural.removing).toBe(true);
    const install = vi.spyOn(net, 'install');
    await installNeural();
    expect(install).not.toHaveBeenCalled();
    install.mockRestore();
    net.info = { ...net.info, installed: false };
    end('access denied');
    await first;
    expect([neural.removing, neural.undeleted, neural.installed]).toEqual([false, true, false]);
    net.remove = real;
    await deleteNeural();
    expect(neural.undeleted).toBe(false);
  });

  it('says a failed download and lets it be tried again', async () => {
    await here(false);
    const real = net.install;
    net.install = () => Promise.reject('no network');
    await installNeural();
    expect([neural.error, neural.progress, neural.installed]).toEqual(['no network', null, false]);
    net.install = () => Promise.reject('canceled');
    await installNeural();
    expect(neural.error).toBeNull();
    net.install = real;
    await installNeural();
    expect(neural.installed).toBe(true);
  });
});

describe('smooth motion', () => {
  const MOTION = '@fpmotion:fpmotion';

  async function able() {
    net.motion = true;
    initUpscale('/res/shaders');
    await settle();
    await settle();
    calls.length = 0;
  }

  it('is not offered by a libmpv without the filter', async () => {
    setMotion(true);
    await settle();
    expect(motion.on).toBe(false);
    expect(filter()).toBeNull();
  });

  it('is one switch for every file, and stays in between two', async () => {
    await able();
    setMotion(true);
    await settle();
    expect(filter()).toBe(MOTION);
    calls.length = 0;
    await open(B);
    expect(filterSteps()).toEqual([]);
    setMotion(false);
    await settle();
    expect(filterSteps()).toEqual([null]);
    expect(calls.at(-1)).toEqual(['vf', 'remove', '@fpmotion']);
  });

  it('stays the last filter when the driver’s upscaler comes after it', async () => {
    await rtxMachine();
    net.motion = true;
    initUpscale('/res/shaders');
    await settle();
    await settle();
    upscale.display = { hdrCapable: true, hdrOutput: true, w: 3840, h: 2160 };
    calls.length = 0;
    setMotion(true);
    await settle();
    setUpscale('rtx');
    await settle();
    await settle();
    expect(filter()).toBe(`${VSR},${MOTION}`);
  });

  it('is asked for again with the next file after mpv refused it', async () => {
    await able();
    net.refused = true;
    setMotion(true);
    await settle();
    expect(motion.engine?.state).toBe('failed');
    net.refused = false;
    calls.length = 0;
    await open(B);
    expect(filter()).toBe(MOTION);
  });

  it('is taken out of a new mpv that was given the list of the one before', async () => {
    net.motion = true;
    initUpscale('/res/shaders');
    await open(A);
    expect(calls).toContainEqual(['vf', 'remove', '@fpmotion']);
  });
});
