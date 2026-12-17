import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markMorph, markShape, type MarkShape } from './mark-home';

describe('the mark turning into a house', () => {
  let frames: FrameRequestCallback[];
  let now: number;
  let drawn: (MarkShape | null)[];
  const draw = (shape: MarkShape | null) => void drawn.push(shape);

  /** Runs up to `n` display frames; answers how many were asked for. */
  function run(n: number): number {
    let ran = 0;
    while (ran < n && frames.length) {
      now += 1000 / 60;
      frames.shift()!(now);
      ran++;
    }
    return ran;
  }

  beforeEach(() => {
    frames = [];
    drawn = [];
    now = 1000;
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => void (frames = []));
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts from the mark’s own corners and triangle', () => {
    const { corners, triangle } = markShape(0, 0);
    expect(corners.startsWith('M3.20 7.60L3.20 5.90C3.20 4.40 4.40 3.20 5.90 3.20L7.60 3.20M20.80 7.60')).toBe(true);
    expect(triangle).toBe('M10.00 9.00L10.00 15.00L15.40 12.00Z');
  });

  it('closes the roof at its ridge and leaves the floor open', () => {
    const [left, right, wall, farWall] = markShape(1, 1).corners.split('M').slice(1);
    expect(left.endsWith('L12.00 3.40')).toBe(true);
    expect(right.endsWith('L12.00 3.40')).toBe(true);
    expect(wall.endsWith('L9.80 20.80')).toBe(true);
    expect(farWall.endsWith('L14.20 20.80')).toBe(true);
  });

  it('comes to rest as the house within half a second and asks for no more frames', () => {
    markMorph(draw, () => false).to(true);
    expect(run(100)).toBeLessThan(30);
    expect(drawn.at(-1)).toEqual(markShape(1, 1));
    expect(frames).toHaveLength(0);
  });

  it('turns back from where it is, without a jump, and ends as the mark', () => {
    const morph = markMorph(draw, () => false);
    morph.to(true);
    run(6);
    const ridge = (s: MarkShape | null) => Number(s!.corners.split('M')[1].split('L').at(-1)!.split(' ')[0]);
    const before = ridge(drawn.at(-1)!);
    morph.to(false);
    run(1);
    expect(Math.abs(ridge(drawn.at(-1)!) - before)).toBeLessThan(0.6);
    run(100);
    expect(drawn.at(-1)).toBeNull();
  });

  it('changes at once for a viewer who asked for less motion', () => {
    const morph = markMorph(draw, () => true);
    morph.to(true);
    morph.to(false);
    expect(drawn).toEqual([markShape(1, 1), null]);
    expect(frames).toHaveLength(0);
  });
});
