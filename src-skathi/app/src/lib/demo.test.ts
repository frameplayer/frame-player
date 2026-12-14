import { describe, expect, it, vi } from 'vitest';

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => ''),
}));

import { command, getProperty } from '$host/mpv';
import { DEMO, demo, demoChapterAt, demoFailed, demoGivesWay, demoLoaded, demoPosition, demoSeek, restoreShaders, startDemo, stopDemo } from './demo.svelte';
import { sunArg } from './demo-sun';

describe("the demo's playhead", () => {
  it('creeps on from the made-up position', async () => {
    await startDemo('sun.glsl');
    expect(demoPosition(0)).toBe(DEMO.position);
    expect(demoPosition(12.5)).toBe(DEMO.position + 12.5);
  });

  it('goes where it is put and creeps on from there', async () => {
    await startDemo('sun.glsl');
    demoPosition(40);
    expect(demoSeek(600)).toBe(600);
    expect(demoPosition(45)).toBe(605);
  });

  it('stays inside the film', async () => {
    await startDemo('sun.glsl');
    demoPosition(10);
    expect(demoSeek(-50)).toBe(0);
    expect(demoSeek(DEMO.duration + 50)).toBe(DEMO.duration - 1);
    expect(demoPosition(1e6)).toBe(DEMO.duration - 1);
  });

  it('starts over with the next demo', async () => {
    await startDemo('sun.glsl');
    demoPosition(30);
    demoSeek(100);
    await startDemo('sun.glsl');
    expect(demoPosition(0)).toBe(DEMO.position);
  });

  it('knows the chapter of a time', () => {
    expect(demoChapterAt(0)).toBe(0);
    expect(demoChapterAt(7 * 60 + 5)).toBe(1);
    expect(demoChapterAt(DEMO.position)).toBe(2);
    expect(demoChapterAt(DEMO.duration)).toBe(4);
  });
});

describe('a source that does not open', () => {
  it('loses its sound, then its clip, and then is reported', async () => {
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl', '', '/r/a.ogg', '/r/sun.glsl');
    vi.mocked(command).mockClear();
    expect(demoFailed()).toBe(true);
    expect(demo.sun.clip).toBe('/r/star.mp4');
    expect(demoFailed()).toBe(true);
    await new Promise((done) => setTimeout(done));
    expect(demo.sun).toMatchObject({ clip: '', shader: 'onboarding-sun-detail.glsl' });
    expect(command).toHaveBeenCalledWith('change-list', ['glsl-shaders', 'append', '/r/sun.glsl']);
    expect(vi.mocked(command).mock.lastCall).toEqual(['loadfile', ['av://lavfi:color=c=black:s=1280x720:r=30', 'replace', '-1', expect.stringContaining('demuxer-max-bytes=')]]);
    expect(demoFailed()).toBe(false);
  });

  it("is not a file of the viewer's", async () => {
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl', '', null, '/r/sun.glsl');
    // Opened over a demo still loading, and over one that has loaded.
    demoGivesWay();
    expect(demoFailed()).toBe(false);
    await demoLoaded();
    expect(demoFailed()).toBe(false);
    expect(demo.sun.clip).toBe('/r/star.mp4');
  });

  it('does not load its spare sun over a file opened meanwhile', async () => {
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl', '', null, '/r/sun.glsl');
    vi.mocked(command).mockClear();
    expect(demoFailed()).toBe(true);
    demoGivesWay();
    await new Promise((done) => setTimeout(done));
    expect(vi.mocked(command).mock.calls).toEqual([['change-list', ['glsl-shaders', 'clr', '']]]);
  });

  it('is told apart from an open that failed before the demo', async () => {
    demo.on = false;
    demoGivesWay();
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl', '', null, '/r/sun.glsl');
    expect(demoFailed()).toBe(true);
  });
});

describe('the end of a demo with a clip', () => {
  const start = async () => {
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl');
    vi.mocked(command).mockClear();
  };

  it("rinses the clip's frames out of mpv before it stops", async () => {
    await start();
    expect(await stopDemo()).toBe(true);
    const calls = vi.mocked(command).mock.calls.filter(([name]) => name === 'loadfile' || name === 'stop');
    expect(calls).toEqual([['loadfile', [expect.stringContaining('s=16x16')]], ['stop']]);
    expect(demo.on).toBe(false);
  });

  it('leaves a file opened meanwhile alone', async () => {
    await start();
    vi.mocked(getProperty).mockImplementation(async (name) => (name === 'path' ? '/films/a.mkv' : ''));
    expect(await stopDemo()).toBe(false);
    vi.mocked(getProperty).mockImplementation(async () => '');
    // Neither stopped nor given the options from before the demo: both are `yieldToFile`'s.
    expect(vi.mocked(command).mock.calls.map(([name]) => name)).toEqual(['loadfile']);
    expect(demo.on).toBe(true);
  });

  it('asks mpv for nothing once a file is being opened', async () => {
    await start();
    demoGivesWay();
    expect(await stopDemo()).toBe(false);
    expect(command).not.toHaveBeenCalled();
    // Nor when the opening began while the rinse ran.
    await start();
    const stopping = stopDemo();
    demoGivesWay();
    expect(await stopping).toBe(false);
    expect(vi.mocked(command).mock.calls.map(([name]) => name)).toEqual(['loadfile']);
  });

  it('leaves the options alone once the file has taken over', async () => {
    await start();
    const stopping = stopDemo();
    // What `yieldToFile` does, while the rinse runs.
    demo.on = false;
    await restoreShaders();
    vi.mocked(command).mockClear();
    expect(await stopping).toBe(false);
    await restoreShaders();
    expect(command).not.toHaveBeenCalled();
  });

  it("keeps a failure of the rinse to itself", async () => {
    await start();
    const stopping = stopDemo();
    expect(demoFailed()).toBe(true);
    await stopping;
    expect(vi.mocked(command).mock.calls.filter(([name]) => name === 'loadfile')).toHaveLength(1);
  });
});
