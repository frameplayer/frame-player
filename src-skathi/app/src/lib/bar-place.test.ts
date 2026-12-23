import { describe, expect, it } from 'vitest';
import { cornerSpot, HOME, HOME_GAP, MARGIN, floatWidth, fromDrag, isHome, isLow, parsePlace, place, serializePlace } from './bar-place';

const WIN = { w: 1280, h: 720, top: 40 };
const W = 520;
const H = 66;

describe('the floating bar in a window', () => {
  it('is 520 wide compact, 560 with the times above, and never wider than the window less 20', () => {
    expect(floatWidth('compact', 1280)).toBe(520);
    expect(floatWidth('regular', 1280)).toBe(560);
    expect(floatWidth('compact', 480)).toBe(460);
  });

  it('stands at home in the middle, 10px over the bottom', () => {
    expect(place(HOME, WIN, W, H)).toEqual({ left: 380, bottom: HOME_GAP, width: W });
  });

  it('put against an edge stays against it in a wider window', () => {
    const { pos } = fromDrag(MARGIN, 16, WIN, W, H);
    expect(pos.x).toBe(0);
    expect(place(pos, { ...WIN, w: 1920 }, W, H).left).toBe(MARGIN);
    const right = fromDrag(5000, 16, WIN, W, H).pos;
    expect(place(right, { ...WIN, w: 1920 }, W, H).left).toBe(1920 - MARGIN - W);
  });

  it('docked near the bottom keeps its gap in px through a change of shape', () => {
    const { pos } = fromDrag(380, 30, WIN, W, H);
    expect(pos.gap).toBe(30);
    expect(place(pos, { w: 1280, h: 960, top: 40 }, W, H).bottom).toBe(30);
    expect(place(pos, { w: 1280, h: 535, top: 40 }, W, H).bottom).toBe(30);
  });

  it('higher up keeps a share of the travel', () => {
    const { pos } = fromDrag(380, 300, WIN, W, H);
    expect(pos.gap).toBeNull();
    const tall = place(pos, { w: 1280, h: 1440, top: 40 }, W, H);
    expect(tall.bottom).toBeGreaterThan(600);
  });

  it('is held inside a smaller window, and the held place is not what is kept', () => {
    const { pos } = fromDrag(5000, 5000, WIN, W, H);
    const small = place(pos, { w: 600, h: 340, top: 40 }, W, H);
    expect(small.left).toBe(600 - MARGIN - W);
    expect(small.bottom).toBe(340 - 40 - MARGIN - H);
    expect(place(pos, WIN, W, H)).toEqual(fromDrag(5000, 5000, WIN, W, H).placed);
  });

  it('a window narrower than the bar and its margins centers it', () => {
    expect(place({ x: 0, gap: 16, y: 1 }, { w: 540, h: 400, top: 40 }, 520, H).left).toBe(10);
  });
});

describe('a drag', () => {
  it('snaps to the middle line within 8px', () => {
    const near = fromDrag(386, 16, WIN, W, H);
    expect(near.centered).toBe(true);
    expect(near.placed.left).toBe(380);
    expect(fromDrag(392, 16, WIN, W, H).centered).toBe(false);
  });

  it('snaps to the home gap, so a drag back home is home', () => {
    expect(isHome(fromDrag(383, 15, WIN, W, H).pos)).toBe(true);
  });

  it('cannot go under the title bar or off the window', () => {
    const top = fromDrag(-200, 5000, WIN, W, H).placed;
    expect(top.left).toBe(MARGIN);
    expect(top.bottom).toBe(720 - 40 - MARGIN - H);
    expect(fromDrag(380, -50, WIN, W, H).placed.bottom).toBe(HOME_GAP);
  });
});

describe('what the bar covers', () => {
  it('is low while its bottom edge is in the lower 35 % of the window', () => {
    expect(isLow(16, 720)).toBe(true);
    expect(isLow(250, 720)).toBe(true);
    expect(isLow(260, 720)).toBe(false);
  });
});

describe('the corner beside a floating bar', () => {
  const button = { w: 220, h: 43 };
  const home = (winW: number) => ({ insetR: (winW - 520) / 2, reach: 82, below: 10 });

  it('is free where the bar leaves room beside it', () => {
    expect(cornerSpot(home(1280), button)).toEqual({ right: 20, bottom: 20 });
    expect(cornerSpot(home(1020), button)).toEqual({ right: 20, bottom: 20 });
  });

  it('gives way to a bar that takes it, at the window’s edge still', () => {
    expect(cornerSpot(home(1018), button)).toEqual({ right: 20, bottom: 92 });
    expect(cornerSpot({ insetR: 10, reach: 100, below: 28 }, button)).toEqual({ right: 20, bottom: 110 });
  });

  it('is free under a bar dragged up over it, and without a bar', () => {
    expect(cornerSpot({ insetR: 10, reach: 400, below: 328 }, button).bottom).toBe(20);
    expect(cornerSpot({ insetR: 0, reach: 0, below: 0 }, button).bottom).toBe(20);
  });

  it('keeps beside the room’s panel', () => {
    expect(cornerSpot(home(1280), button, 420)).toEqual({ right: 420, bottom: 92 });
  });
});

describe('storage', () => {
  it('reads back what it writes', () => {
    const pos = fromDrag(100, 300, WIN, W, H).pos;
    expect(parsePlace(serializePlace(pos))).toEqual({ x: Math.round(pos.x * 1e4) / 1e4, gap: null, y: Math.round(pos.y * 1e4) / 1e4 });
    expect(parsePlace(serializePlace(HOME))).toEqual(HOME);
  });

  it('anything else is home', () => {
    expect(parsePlace(null)).toEqual(HOME);
    expect(parsePlace('nope')).toEqual(HOME);
    expect(parsePlace('{"x":"a"}')).toEqual(HOME);
    expect(parsePlace('{"x":2,"gap":400}')).toEqual({ x: 1, gap: 48, y: 1 });
  });

  it('a bar kept at the old home gap is at home', () => {
    expect(isHome(parsePlace('{"x":0.5,"gap":16,"y":1}'))).toBe(true);
  });
});
