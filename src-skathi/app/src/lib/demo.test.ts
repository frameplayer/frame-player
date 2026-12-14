import { describe, expect, it, vi } from 'vitest';

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => ''),
}));

import { command, getProperty } from '$host/mpv';
import { DEMO, demo, demoChapterAt, demoFailed, demoPosition, demoSeek, startDemo, stopDemo } from './demo.svelte';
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
});

describe('the end of a demo with a clip', () => {
  const start = async () => {
    demo.sun = { ...sunArg('star'), clip: '/r/star.mp4' };
    await startDemo('/r/star.glsl');
    vi.mocked(command).mockClear();
  };

  it("rinses the clip's frames out of mpv before it stops", async () => {
    await start();
    await stopDemo();
    const calls = vi.mocked(command).mock.calls.filter(([name]) => name === 'loadfile' || name === 'stop');
    expect(calls).toEqual([['loadfile', [expect.stringContaining('s=16x16')]], ['stop']]);
    expect(demo.on).toBe(false);
  });

  it('leaves a file opened meanwhile alone', async () => {
    await start();
    vi.mocked(getProperty).mockImplementation(async (name) => (name === 'path' ? '/films/a.mkv' : ''));
    await stopDemo();
    vi.mocked(getProperty).mockImplementation(async () => '');
    expect(vi.mocked(command).mock.calls.map(([name]) => name)).not.toContain('stop');
  });
});
