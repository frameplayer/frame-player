/**
 * When smooth motion asks for fewer frames: mpv drops what the graphics card has no time to show,
 * and one bad stretch is not yet the machine.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = { drops: 0, blend: 'no', refuses: false, told: [] as boolean[], say: (_: unknown) => {} };
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => {}),
  setProperty: vi.fn(async (_: string, v: string) => {
    if (host.refuses) throw new Error('no');
    host.blend = v;
  }),
  getProperty: vi.fn(async (name: string) => (name === 'frame-drop-count' ? host.drops : name === 'interpolation' ? host.blend : null)),
}));
vi.mock('$host/neural', () => ({
  motionSupported: async () => true,
  motionState: () => ({ state: 'running', fps: 24, rate: 5, lines: 720, ms: 15, error: null }),
  motionShow: (_s: number, _p: boolean, crowded: boolean) => host.told.push(crowded),
  onMotionState: (f: (s: unknown) => void) => ((host.say = f), () => {}),
}));

import { player } from './player.svelte';
import { t } from './i18n.svelte';
import { applyMotion, findMotion, initMotion, keepMotion, motionBlendingChosen, motionStatus, motionStepAside, tellMotion, watchMotion } from './motion.svelte';

/// One look, after so many more dropped frames.
async function look(more: number, load = 'anime') {
  host.drops += more;
  await watchMotion(load);
}

beforeEach(async () => {
  player.filename = 'a.mkv';
  player.paused = false;
  initMotion();
  await findMotion();
  keepMotion(true);
  await applyMotion(false);
  await look(0, 'off');
  await look(0);
  host.told.length = 0;
});

describe('the line under the switch', () => {
  it('takes the speed from the engine, which counts it already', () => {
    player.speed = 1.5;
    host.say({ state: 'running', fps: 36, rate: 120 / 36, lines: 720, ms: 15, error: null });
    expect(motionStatus()).toMatch(/36.*120/);
    player.speed = 1;
  });

  it('blames the driver’s HDR and not the video, when that is on', () => {
    host.say({ state: 'format', fps: 24, rate: null, lines: null, ms: null, error: null });
    expect(motionStatus(true)).not.toBe(motionStatus(false));
    const format = motionStatus();
    for (const [state, key] of [['dolbyvision', 'motion.dolby_vision'], ['time', 'motion.no_time']] as const) {
      host.say({ state, fps: 24, rate: null, lines: null, ms: null, error: null });
      expect(motionStatus()).toBe(t(key));
      expect(motionStatus()).not.toBe(format);
    }
  });
});

describe('a picture in two layers', () => {
  it('stays out, and says why, while the film has an enhancement layer in a track of its own', async () => {
    const { command } = await import('$host/mpv');
    player.filePath = '/films/disc.m2ts';
    player.tracksOf = '/films/disc.m2ts';
    player.layeredVideo = true;
    vi.mocked(command).mockClear();
    await applyMotion(false);
    expect(vi.mocked(command).mock.calls).toContainEqual(['vf', ['remove', '@fpmotion']]);
    expect(motionStatus()).toBe(t('motion.dolby_vision'));
    // The list of another file says nothing of this one.
    player.tracksOf = '/films/other.mkv';
    expect(motionStatus()).not.toBe(t('motion.dolby_vision'));
    // Until the list of this file is read, a filter that is out waits.
    player.layeredVideo = false;
    await applyMotion(false);
    expect(vi.mocked(command).mock.calls.filter((c) => c[0] === 'vf' && (c[1] as string[])[0] === 'add')).toEqual([]);
    // One that is in stays from one file to the next until the list says otherwise.
    player.tracksOf = player.filePath;
    await applyMotion(false);
    vi.mocked(command).mockClear();
    player.filePath = '/films/next.mkv';
    await applyMotion(false);
    expect(vi.mocked(command).mock.calls.filter((c) => c[0] === 'vf')).toEqual([]);
    player.tracksOf = null;
    player.filePath = null;
  });
});

describe('smooth motion on a busy graphics card', () => {
  it('halves the display’s rate after two bad stretches in a row', async () => {
    await look(75);
    await look(0);
    await look(75);
    expect(host.told).toEqual([]);
    await look(75);
    expect(host.told).toEqual([true]);
    // Said once, and kept.
    await look(75);
    expect(host.told).toEqual([true]);
  });

  it('puts up with a few', async () => {
    for (let i = 0; i < 5; i++) await look(5);
    expect(host.told).toEqual([]);
  });

  it('tries the whole rate again with other work', async () => {
    await look(75);
    await look(75);
    host.told.length = 0;
    await look(0, 'off');
    expect(host.told).toEqual([false]);
  });

  it('does not count what was dropped around a pause', async () => {
    await look(75);
    player.paused = true;
    await look(75);
    player.paused = false;
    await look(75);
    await look(75);
    expect(host.told).toEqual([]);
  });

  it('nor across one that came and went between two looks', async () => {
    await look(0);
    await look(75);
    player.paused = true;
    tellMotion();
    player.paused = false;
    tellMotion();
    host.told.length = 0;
    await look(75);
    await look(75);
    expect(host.told).toEqual([]);
  });
});

describe('mpv’s own blending', () => {
  it('is not brought back over a choice made after mpv refused to', async () => {
    await applyMotion(true);
    host.blend = 'yes';
    await applyMotion(false);
    host.refuses = true;
    await applyMotion(true);
    host.refuses = false;
    motionBlendingChosen(false);
    await applyMotion(true);
    expect(host.blend).toBe('no');
  });

  it('comes back even when mpv refused it once, or the filter had stepped aside', async () => {
    await motionStepAside();
    host.blend = 'motion';
    await applyMotion(false);
    expect(host.blend).toBe('no');
    await motionStepAside();
    keepMotion(false);
    host.refuses = true;
    await applyMotion(false);
    expect(host.blend).toBe('no');
    host.refuses = false;
    await applyMotion(false);
    expect(host.blend).toBe('motion');
  });
});
