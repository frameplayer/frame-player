import { expect, it } from 'vitest';

import { borderOf } from './cover-edge';

const ALONG = 64;
const BLACK = [0, 0, 0, 255];
const BLUE = [90, 120, 150, 255];

/// A side `line` rows of `color` deep, and four of the picture under them.
const side = (line: number, color = BLACK) =>
  new Uint8ClampedArray(Array.from({ length: (line + 4) * ALONG }, (_, i) => (i < line * ALONG ? color : BLUE)).flat());

it('is the colour of a border and its depth on the thinnest side', () => {
  expect(borderOf([side(5), side(5), side(5), side(5)])).toEqual({ color: 'rgb(0, 0, 0)', depth: 5 });
  expect(borderOf([side(9), side(5), side(3), side(12)])).toEqual({ color: 'rgb(0, 0, 0)', depth: 3 });
});

it('goes as deep as was read on a plain ground', () => {
  expect(borderOf([side(6, BLUE), side(6, BLUE), side(6, BLUE), side(6, BLUE)])?.depth).toBe(10);
});

it('forgives what JPEG does to a line, and a few pixels of something else', () => {
  const noisy = side(5).map((v, i) => (i % 4 === 3 ? v : v + (i % 9)));
  noisy.set([200, 40, 40, 255], 12);
  expect(borderOf([noisy, side(5), side(5), side(5)])?.depth).toBe(5);
});

it('is none where a side is the picture, or of another colour', () => {
  expect(borderOf([side(5), side(5), side(5), side(0)])).toBeNull();
  expect(borderOf([side(5), side(5), side(5), side(5, [255, 255, 255, 255])])).toBeNull();
});

it('is none for a picture that is seen through', () => {
  const clear = side(5, [0, 0, 0, 0]);
  expect(borderOf([clear, clear, clear, clear])).toBeNull();
});
