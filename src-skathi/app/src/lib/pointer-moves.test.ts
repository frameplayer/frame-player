import { describe, expect, it } from 'vitest';

import { PointerMoves } from './pointer-moves';

const still = { movementX: 0, movementY: 0 };

describe('the pointer’s own moves', () => {
  it('takes no window that changed under a resting pointer for one', () => {
    const moves = new PointerMoves();
    moves.moved({ x: 500, y: 300 }, still);
    // The window went from a corner to the whole screen: the event moved by the window's change.
    expect(moves.moved({ x: 500, y: 300 }, { movementX: 420, movementY: -180 })).toBe(false);
    expect(moves.moved({ x: 501, y: 300 }, still)).toBe(true);
  });

  it('goes by the event where the host does not know the place', () => {
    const moves = new PointerMoves();
    expect(moves.moved(null, still)).toBe(false);
    expect(moves.moved(null, { movementX: 0, movementY: 2 })).toBe(true);
  });
});
