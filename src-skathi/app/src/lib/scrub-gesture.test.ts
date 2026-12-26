/** The wheel's scrub and a drag under the scrub engine's pictures: what mpv is sent, and when it plays. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
const props: Record<string, unknown> = {};
const host = vi.hoisted(() => ({ scrubOpen: vi.fn(async () => true), scrubGo: vi.fn(), scrubEnd: vi.fn() }));
vi.mock('$host/scrub', () => host);
const stepping = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock('./frame-step.svelte', async (orig) => ({ ...(await orig<typeof import('./frame-step.svelte')>()), frameStepBeforeSeek: () => stepping.gate }));
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (name: string, args: unknown[] = []) => {
    sent.push(`${name} ${args.join(' ')}`);
    if (name === 'cycle' && args[0] === 'pause') props.pause = !props.pause;
  }),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async (name: string, value: unknown) => void (props[name] = value)),
}));
vi.mock('$host/settings-window', () => ({
  HostWindow: null,
  FULLSCREEN_TAKES_SETTINGS: true,
  canHostWindow: () => false,
  forcedSettingsPlace: () => null,
  onPlayerMinimized: () => () => {},
  playerMinimized: () => false,
  windowRaise: () => false,
  windowToFront: () => false,
}));

import { playback, seekBy, seekFraction, togglePause } from './playback.svelte';
import { seekChapter } from './player/chapters';
import { player } from './player.svelte';
import { sourceId } from './source';
import { noteSeekLanded, undoStack } from './undo-log';
import { endKeyScrub, endScrub, initSeek, noteSeekReport, onSeekCancel, onSeekDown, onSeekMove, onSeekUp, resetSeekProbe, scrubBy, seek } from './seek.svelte';

const bar = {
  matches: () => false,
  querySelector: () => null,
  style: { setProperty: () => {} },
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 10, right: 100, bottom: 10 }),
};
const at = (x: number) => ({ clientX: x, clientY: 5, pointerId: 1, button: 0, currentTarget: bar }) as unknown as PointerEvent;
const seeks = () => sent.filter((s) => s.startsWith('seek '));

let film = 0;
beforeEach(async () => {
  vi.useFakeTimers();
  // The last test's seek has its answer.
  await vi.advanceTimersByTimeAsync(5000);
  Object.assign(player, { filename: 'film', filePath: `/films/${++film}.mkv`, duration: 1000, timePos: 100, paused: false });
  Object.assign(props, { pause: false, mute: true });
  seek.wrapEl = bar as unknown as HTMLElement;
  seek.value = 100;
  sent.length = 0;
  vi.clearAllMocks();
  // The last film's seeks never landed here, and it was found slow.
  resetSeekProbe();
});

/** The engine has answered for this film. */
async function answered() {
  onSeekDown(at(10));
  await vi.advanceTimersByTimeAsync(0);
  onSeekCancel();
  await vi.advanceTimersByTimeAsync(0);
  sent.length = 0;
  vi.clearAllMocks();
}

/** A gesture's last seek has run its course: the next test's fake clock drops the timers still set. */
afterEach(async () => void (await vi.advanceTimersByTimeAsync(5000)));

describe('under the engine', () => {
  it('the wheel sends mpv one seek, and holds it until that has landed', async () => {
    await answered();
    scrubBy(10);
    scrubBy(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(seeks()).toEqual([]);
    expect(props.pause).toBe(true);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks()).toEqual(['seek 120 absolute+exact']);
    expect(host.scrubEnd.mock.calls).toEqual([[true]]);
    expect(props.pause).toBe(false);
  });

  it('a paused film stays paused', async () => {
    props.pause = true;
    await answered();
    scrubBy(10);
    await vi.advanceTimersByTimeAsync(0);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(props.pause).toBe(true);
  });

  it('the wheel comes back to the one place mpv was sent', async () => {
    // Fingers on the trackpad: the gesture does not end by itself.
    seek.fingersDown = true;
    scrubBy(-200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seeks()[0]).toMatch(/^seek 0 /);
    scrubBy(3);
    scrubBy(-3);
    seek.fingersDown = false;
    expect(host.scrubGo.mock.calls.at(-1)?.[0]).toBe(0);
    endScrub();
    await vi.advanceTimersByTimeAsync(5000);
  });

  it('a canceled drag puts the knob back where mpv is', async () => {
    await answered();
    onSeekDown(at(10));
    onSeekMove(at(60));
    expect(seek.value).toBeGreaterThan(500);
    onSeekCancel();
    expect(seek.value).toBe(100);
  });
});

describe('the end of a gesture', () => {
  const report = (pos: number) => {
    player.timePos = pos;
    noteSeekReport();
  };

  it('the knob waits for playback to come to the wheel\'s place', async () => {
    await answered();
    scrubBy(50);
    await vi.advanceTimersByTimeAsync(0);
    endScrub();
    await vi.advanceTimersByTimeAsync(20);
    expect(props.pause).toBe(false);
    // mpv has taken the seek and is still where it was.
    report(100.04);
    expect(seek.settling).toBe(true);
    report(150);
    expect(seek.settling).toBe(false);
  });

  it('without the engine too, with a preview still on its way', async () => {
    host.scrubOpen.mockResolvedValueOnce(false);
    scrubBy(50);
    await vi.advanceTimersByTimeAsync(0);
    endScrub();
    expect(seek.settling).toBe(true);
    await vi.advanceTimersByTimeAsync(510);
    expect(seeks()).toEqual(['seek 150 absolute+exact', 'seek 150 absolute+exact']);
    expect(seek.settling).toBe(true);
    report(150);
    expect(seek.settling).toBe(false);
  });

  it('the knob goes to where playback is when it never comes to the place', async () => {
    await answered();
    scrubBy(50);
    endScrub();
    player.timePos = 130;
    await vi.advanceTimersByTimeAsync(5000);
    expect(seek.settling).toBe(false);
    expect(seek.value).toBe(130);
  });

  it('another seek lets the knob go', async () => {
    await answered();
    scrubBy(50);
    endScrub();
    expect(seek.settling).toBe(true);
    seekBy(5);
    expect(seek.settling).toBe(false);
  });

  it('a drag that rested on its place does not hold the knob', async () => {
    await answered();
    onSeekDown(at(10));
    onSeekMove(at(60));
    await vi.advanceTimersByTimeAsync(700);
    // mpv lands on the first frame at or after the place.
    report(600.02);
    onSeekUp(at(60));
    expect(seeks()).toEqual(['seek 600 absolute+exact']);
    report(600.06);
    expect(seek.settling).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(props.pause).toBe(false);
  });

  it('nor does a seek to where the film already is, a frame off', async () => {
    await answered();
    player.timePos = 150.02;
    scrubBy(-0.02);
    endScrub();
    report(150.06);
    expect(seek.settling).toBe(false);
  });

  it('and so does a chapter', async () => {
    initSeek({ stepMode: () => false, cancelStep: () => {}, flushStepThenCancel: () => {}, schedulePrewarm: () => {}, useStepEngine: false });
    player.chapters = [{ index: 0, title: 'One', time: 300 }];
    await answered();
    scrubBy(50);
    endScrub();
    expect(seek.settling).toBe(true);
    seekChapter(0);
    expect(seek.settling).toBe(false);
    player.chapters = [];
  });

  it('the wheel\'s own mute is gone from the volume bar at once', async () => {
    props.mute = false;
    player.muted = false;
    player.volume = 50;
    scrubBy(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(props.mute).toBe(true);
    player.muted = true;
    expect(playback.muted).toBe(false);
    endScrub();
    expect(playback.muted).toBe(false);
    expect(props.mute).toBe(false);
  });
});

describe('a click on the bar', () => {
  it('shows the picture of the place and none on the way, and does not pause', async () => {
    await answered();
    onSeekDown(at(60));
    // The hand is not quite still.
    onSeekMove(at(61));
    onSeekUp(at(61));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.scrubGo.mock.calls).toEqual([[610, 100, true]]);
    expect(seeks()).toEqual(['seek 610 absolute+exact']);
    expect(props.pause).toBe(false);
  });

  it('dragged on, it is a drag', async () => {
    await answered();
    onSeekDown(at(60));
    onSeekMove(at(64));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.scrubGo.mock.calls).toEqual([[640, 100, false]]);
    expect(props.pause).toBe(true);
    onSeekCancel();
  });
});

describe('a seek key under the engine', () => {
  const steps = () => host.scrubGo.mock.calls.map(([pos, , only]) => [pos, only]);

  it('pressed: the exact picture at once, one exact seek, and no pause', async () => {
    await answered();
    seekBy(5);
    expect(steps()).toEqual([[105, true]]);
    expect(host.scrubEnd.mock.calls).toEqual([[true]]);
    expect(seeks()).toEqual(['seek 105 absolute+exact']);
    await vi.advanceTimersByTimeAsync(300);
    expect(props.pause).toBe(false);
    expect(props.mute).toBe(true);
  });

  it('pressed again before mpv is there: from where the last press is taking the film', async () => {
    await answered();
    seekBy(5);
    seekBy(5);
    seekBy(-1, true);
    expect(seeks()).toEqual(['seek 105 absolute+exact', 'seek 110 absolute+exact', 'seek 109 absolute+exact']);
  });

  it('the first one over a film goes to mpv, and the picture comes when the engine has opened', async () => {
    seekBy(5);
    expect(seeks()).toEqual(['seek 5 relative+exact']);
    expect(host.scrubGo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps()).toEqual([[105, true]]);
    expect(host.scrubEnd.mock.calls).toEqual([[false]]);
  });

  it('a picture waited for is not shown for a press that another one followed', async () => {
    let open = (_: boolean) => {};
    host.scrubOpen.mockImplementationOnce(() => new Promise<boolean>((r) => (open = r)));
    seekBy(5);
    player.duration = 0;
    seekBy(5);
    player.duration = 1000;
    open(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.scrubGo).not.toHaveBeenCalled();
  });

  it('held: the film runs with mpv paused, which is sent one seek at the release', async () => {
    await answered();
    seekBy(5);
    sent.length = 0;
    seekBy(5, false, true);
    seekBy(5, false, true);
    // Slower than the wheel's end: a key repeats as slowly as its owner has set it.
    await vi.advanceTimersByTimeAsync(1000);
    seekBy(5, false, true);
    expect(seeks()).toEqual([]);
    expect(props.pause).toBe(true);
    endKeyScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks()).toEqual(['seek 120 absolute+exact']);
    expect(props.pause).toBe(false);
  });

  it('held, and the release never came', async () => {
    await answered();
    seekBy(5, false, true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks()).toEqual(['seek 105 absolute+exact']);
    expect(props.pause).toBe(false);
  });

  it('held in an A–B loop: a seek for each repeat, round the loop', async () => {
    await answered();
    Object.assign(player, { loopA: 98, loopB: 108 });
    seekBy(5, false, true);
    seekBy(5, false, true);
    Object.assign(player, { loopA: null, loopB: null });
    expect(seeks()).toEqual(['seek 105 absolute+exact', 'seek 100 absolute+exact']);
    expect(props.pause).toBe(false);
  });

  it('without the engine each repeat is a seek of its own', async () => {
    host.scrubOpen.mockResolvedValueOnce(false);
    seekBy(5);
    await vi.advanceTimersByTimeAsync(0);
    seekBy(5, false, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(seeks()).toEqual(['seek 5 relative+exact', 'seek 5 relative+exact']);
    expect(host.scrubGo).not.toHaveBeenCalled();
    expect(seek.scrubbing).toBe(false);
  });

  it('at the very end of the film the seek is mpv\'s alone', async () => {
    await answered();
    player.timePos = 997;
    seekBy(5);
    expect(host.scrubGo).not.toHaveBeenCalled();
    expect(seeks()).toEqual(['seek 5 relative+exact']);
  });

  it('over a film whose exact seeks are slow the first press goes by keyframes, and the next is the engine\'s', async () => {
    seekBy(5);
    await vi.advanceTimersByTimeAsync(5000);
    Object.assign(player, { filePath: `/films/${++film}.mkv`, timePos: 100 });
    sent.length = 0;
    vi.clearAllMocks();
    seekBy(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.scrubGo).not.toHaveBeenCalled();
    seekBy(5);
    expect(seeks()).toEqual(['seek 5 relative+keyframes', 'seek 110 absolute+exact']);
  });

  it('a digit shows the way there too', async () => {
    await answered();
    seekFraction(50);
    expect(steps()).toEqual([[500, false]]);
    expect(host.scrubEnd.mock.calls).toEqual([[true]]);
    expect(seeks()).toEqual(['seek 500 absolute+exact']);
  });

  it('pressed as frame stepping ends: one step from where it was, though undo has it as done already', async () => {
    stepping.gate = Promise.resolve();
    Object.assign(player, { loopA: 98, loopB: 104 });
    seekBy(5);
    await vi.advanceTimersByTimeAsync(0);
    stepping.gate = null;
    Object.assign(player, { loopA: null, loopB: null });
    expect(seeks()).toEqual(['seek 99 absolute+exact']);
  });

  it('pressed a third time as mpv lands the first', async () => {
    await answered();
    seekBy(5);
    await vi.advanceTimersByTimeAsync(150);
    seekBy(5);
    player.timePos = 105;
    noteSeekLanded();
    await vi.advanceTimersByTimeAsync(200);
    seekBy(5);
    expect(seeks().at(-1)).toBe('seek 115 absolute+exact');
  });

  it('held again before mpv is where the last hold ended: on from the presses between', async () => {
    await answered();
    seekBy(5, false, true);
    seekBy(5, false, true);
    endKeyScrub();
    seekBy(-5);
    seekBy(-5, false, true);
    expect(steps().at(-1)).toEqual([100, false]);
    endKeyScrub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seeks().at(-1)).toBe('seek 100 absolute+exact');
    expect(props.pause).toBe(false);
  });

  it('a pause pressed during a hold is a pause', async () => {
    await answered();
    seekBy(5, false, true);
    await vi.advanceTimersByTimeAsync(0);
    // mpv's own word for the pause of the gesture.
    player.paused = true;
    sent.length = 0;
    togglePause();
    expect(player.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent.filter((s) => s.includes('pause'))).toEqual(['cycle pause']);
    expect(props.pause).toBe(true);
  });

  it('the bar clicked during a hold: undo goes back to where the hold had come', async () => {
    await answered();
    seekBy(50, false, true);
    onSeekDown(at(80));
    onSeekUp(at(80));
    expect(undoStack.find('undo', sourceId(player.filePath!))).toMatchObject({ from: 150, to: 800 });
    await vi.advanceTimersByTimeAsync(5000);
  });

  it('a film the engine has refused is not asked for again by each repeat', async () => {
    host.scrubOpen.mockResolvedValueOnce(false);
    seekBy(5);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i++) seekBy(5, false, true);
    expect(host.scrubOpen).toHaveBeenCalledTimes(1);
  });
});
