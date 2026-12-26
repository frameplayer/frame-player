import { describe, expect, it } from 'vitest';

import type { GraphicsCards } from '$host/graphics';

import { graphicsLine, worthChoosing } from './gpu-choice';

const small = { key: '1002:0001:0', label: 'Small' };
const big = { key: '10de:0002:0', label: 'Big' };
const cards = (over: Partial<GraphicsCards>): GraphicsCards => ({ cards: [small, big], chosen: null, active: 'Small', activeKey: small.key, opener: false, problem: null, restart: false, ...over });

describe('the graphics card', () => {
  it('is a choice only between two', () => {
    expect(worthChoosing(null)).toBe(false);
    expect(worthChoosing(cards({}))).toBe(true);
    expect(worthChoosing(cards({ cards: [small] }))).toBe(false);
    expect(worthChoosing(cards({ cards: [small], chosen: small }))).toBe(false);
  });

  it('is still shown while the chosen one is away', () => {
    expect(worthChoosing(cards({ cards: [small], chosen: big, problem: 'missing' }))).toBe(true);
  });

  it('is a line of the report', () => {
    expect(graphicsLine(cards({}))).toBe('Small (automatic), 2 in the machine');
    expect(graphicsLine(cards({ chosen: big, active: 'Big', activeKey: big.key }))).toBe('Big (chosen), 2 in the machine');
    // The driver has renamed it since.
    expect(graphicsLine(cards({ chosen: big, active: 'Big (TM)', activeKey: big.key }))).toBe('Big (TM) (chosen), 2 in the machine');
    expect(graphicsLine(cards({ opener: true }))).toBe('Small (as the window that opened this one), 2 in the machine');
    expect(graphicsLine(cards({ chosen: big, restart: true }))).toBe('Small (Big from the next start), 2 in the machine');
    expect(graphicsLine(cards({ chosen: big, problem: 'crashed', restart: true }))).toBe('Small (chosen Big: crashed), 2 in the machine');
    // `SK_ADAPTER` decided over the choice.
    expect(graphicsLine(cards({ chosen: big }))).toBe('Small (Big chosen, not used), 2 in the machine');
  });
});
