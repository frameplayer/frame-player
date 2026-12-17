import { describe, expect, it } from 'vitest';
import { partFrames, type PartBox } from './bar-motion';

const at = (x: number, y: number, w: number, h: number, glyph = 0): PartBox => ({ x, y, w, h, glyph });

describe('how a part of the bar travels', () => {
  it('takes a button by its middle and its glyph by size, whatever the button’s box', () => {
    const frames = partFrames('whole', at(100, 50, 42, 36, 22), at(205, 60, 32, 32, 20))!;
    expect(frames[0].transform).toBe('translate(-100px, -8px) scale(1.1)');
    expect(frames[1].transform).toBe('translate(0px, 0px) scale(1)');
  });

  it('moves nothing that stands where it stood', () => {
    expect(partFrames('whole', at(10, 10, 42, 36, 22), at(5, 10, 52, 36, 22))).toBeNull();
    expect(partFrames('slider', at(10, 10, 90, 34), at(10, 11, 90, 32))).toBeNull();
    expect(partFrames('plate', at(16, 600, 900, 90), at(16, 600, 900, 90))).toBeNull();
  });

  it('keeps a slider’s width and margin at one sum, so its neighbours stay', () => {
    const [a, b] = partFrames('slider', at(60, 10, 90, 34), at(50, 10, 64, 32), 6)!;
    const sum = (f: Keyframe) => parseFloat(String(f.width)) + parseFloat(String(f.marginRight));
    expect(sum(a)).toBe(sum(b));
    expect(a.width).toBe('90px');
    expect(b.marginRight).toBe('6px');
  });

  it('gives the panel its whole box, a change of height alone included', () => {
    const [a, b] = partFrames('plate', at(16, 560, 900, 122), at(16, 593, 900, 89))!;
    expect(a).toEqual({ transform: 'translate(0px, -33px)', width: '900px', height: '122px' });
    expect(b).toEqual({ transform: 'translate(0px, 0px)', width: '900px', height: '89px' });
  });

  it('takes the preview by the middle of its bottom edge and keeps its own centring', () => {
    const [a, b] = partFrames('tip', at(308, 394, 184, 137), at(302, 434.5, 196, 131.5))!;
    expect(a.transform).toBe('translateX(-50%) translate(0px, -35px)');
    expect(b.transform).toBe('translateX(-50%) translate(0px, 0px)');
    expect(partFrames('tip', at(308, 394, 184, 137), at(308, 394.2, 184, 137))).toBeNull();
  });
});
