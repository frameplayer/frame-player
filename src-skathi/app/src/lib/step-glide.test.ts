import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isNotch, StepGlide } from './step-glide';

let now = 0;
let frames: (() => void)[] = [];
const frame = (ms = 10) => {
  now += ms;
  const run = frames;
  frames = [];
  for (const f of run) f();
};
beforeEach(() => {
  now = 1000;
  frames = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const box = (scrollTop = 0) => ({ scrollTop, scrollHeight: 1000, clientHeight: 400 });

it('takes a notch over several frames and lands exactly', () => {
  const b = box();
  const g = new StepGlide<ReturnType<typeof box>>();
  g.by(b, 100);
  frame();
  expect(b.scrollTop).toBeGreaterThan(0);
  expect(b.scrollTop).toBeLessThan(30);
  for (let i = 0; i < 12; i++) frame();
  expect(b.scrollTop).toBe(100);
  expect(g.box).toBeNull();
  expect(frames).toHaveLength(0);
});

it('adds the notches of a burst, never standing still, and stops at the end', () => {
  const b = box();
  const g = new StepGlide<ReturnType<typeof box>>();
  let last = 0;
  for (let i = 0; i < 9; i++) {
    g.by(b, 100);
    frame();
    expect(b.scrollTop).toBeGreaterThan(last);
    last = b.scrollTop;
  }
  for (let i = 0; i < 13; i++) frame();
  expect(b.scrollTop).toBe(600);
});

it('lets go of a box something else moved, and goes on from where that left it', () => {
  const b = box();
  const g = new StepGlide<ReturnType<typeof box>>();
  g.by(b, 100);
  frame();
  b.scrollTop = 300;
  frame();
  expect(b.scrollTop).toBe(300);
  expect(g.box).toBeNull();
  g.by(b, -100);
  for (let i = 0; i < 13; i++) frame();
  expect(b.scrollTop).toBe(200);
});

it('counts a notch from the end of a box that has become shorter, and says where it is heading', () => {
  const b = box(300);
  const g = new StepGlide<ReturnType<typeof box>>();
  g.by(b, 300);
  expect(g.heading(b)).toBe(600);
  b.scrollHeight = 850;
  g.by(b, -100);
  expect(g.heading(b)).toBe(350);
  b.scrollTop = 10;
  expect(g.heading(b)).toBe(10);
});

it('moves at once where motion is reduced', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const b = box();
  new StepGlide<ReturnType<typeof box>>().by(b, 100);
  frame();
  expect(b.scrollTop).toBe(100);
});

it('knows a notch by what macOS says, and by whole lines where nothing is said', () => {
  expect(isNotch('notch', 0, 40)).toBe(true);
  expect(isNotch('moved', 0, 100)).toBe(false);
  expect(isNotch('smooth', 0, 100)).toBe(false);
  expect(isNotch(null, 0, -100)).toBe(true);
  expect(isNotch(null, 0, 100 / 3)).toBe(true);
  expect(isNotch(null, 0, 41)).toBe(false);
  expect(isNotch(null, 0, 3)).toBe(false);
  expect(isNotch(null, 2, 100)).toBe(false);
});
