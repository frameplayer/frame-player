import { describe, expect, it } from 'vitest';
import { pillTop } from './pill-place';

const pill = { top: 64, height: 32, half: 35 };
const line = (y0: number, y1: number, x0 = 0.3, x1 = 0.7) => ({ x0, x1, y0: y0 / 600, y1: y1 / 600 });
const top = (...lines: Parameters<typeof pillTop>[1]) => pillTop(pill, lines, 1000, 600);

describe("the held speed's pill", () => {
  it('stands at its own place with nothing there', () => {
    expect(top()).toBe(64);
    expect(top(null, line(540, 570))).toBe(64);
    expect(top(line(20, 50))).toBe(64);
  });

  it('stands under a line drawn at its place, and under a second one under that', () => {
    expect(top(line(56, 90))).toBe(98);
    expect(top(line(100, 130), line(56, 90))).toBe(138);
  });

  it('is not moved by a line to the side of it', () => {
    expect(top(line(56, 90, 0, 0.4))).toBe(64);
  });

  it('keeps its place where the lines leave none', () => {
    expect(top(line(30, 290))).toBe(64);
  });
});
