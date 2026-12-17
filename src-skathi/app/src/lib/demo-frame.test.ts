import { describe, expect, it } from 'vitest';
import { DEMO_FRAME, DEMO_FRAME_ASPECT } from './demo-frame';

/// The width and height of a baseline or progressive JPEG, from its start-of-frame segment.
function jpegSize(bytes: Uint8Array): [number, number] {
  let i = 2;
  while (i < bytes.length) {
    const marker = bytes[i + 1];
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xc0 || marker === 0xc2) {
      return [(bytes[i + 7] << 8) | bytes[i + 8], (bytes[i + 5] << 8) | bytes[i + 6]];
    }
    i += 2 + len;
  }
  throw new Error('no start-of-frame segment');
}

describe('the demo frame', () => {
  it('has the shape the preview box is given while the demo plays', () => {
    const bytes = Uint8Array.from(atob(DEMO_FRAME.split(',')[1]), (c) => c.charCodeAt(0));
    const [w, h] = jpegSize(bytes);
    const [aw, ah] = DEMO_FRAME_ASPECT.split('/').map(Number);
    expect(w / h).toBeCloseTo(aw / ah, 2);
  });
});
