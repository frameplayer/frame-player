import { expect, it } from 'vitest';

import { washOver } from './wash';

it('is the base alone without a cover', () => {
  expect(washOver('#0e0e13', null)).toEqual({ mean: '#0e0e13', pixels: '' });
});

it('lays the blur over the base at its opacity, and takes the mean', () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
  // 10 + (255 - 10) * 0.3 = 83.5; 10 - 10 * 0.3 = 7; their mean 45.25.
  expect(washOver('#0a0a0a', pixels)).toEqual({ mean: '#2d2d2d', pixels: '545454070707' });
});
