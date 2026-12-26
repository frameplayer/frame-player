/**
 * Quick choices of a card: saved one after another, the last one holds, and no restart in between.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GraphicsCards } from '$host/graphics';

const small = { key: '1002:0001:0', label: 'Small' };
const big = { key: '10de:0002:0', label: 'Big' };
const state = (chosen: typeof small | null): GraphicsCards => ({ cards: [small, big], chosen, active: 'Small', activeKey: small.key, problem: null, restart: chosen === big, opener: false });

const sent: { key: string | null; done: (fail?: boolean) => void }[] = [];
const restarts = vi.fn(async () => undefined);
vi.mock('$host/graphics', () => ({
  graphicsCards: vi.fn(async () => state(null)),
  chooseGraphicsCard: vi.fn(
    (key: string | null) =>
      new Promise((ok, no) => {
        sent.push({ key, done: (fail) => (fail ? no('disk full') : ok(state(key === big.key ? big : key === small.key ? small : null))) });
      }),
  ),
}));
vi.mock('$host/app', async (orig) => ({ ...(await orig<typeof import('$host/app')>()), restartApp: () => restarts() }));
vi.mock('./restart-place', () => ({ keepPlaceForRestart: vi.fn() }));

import { chooseGpu, gpu, readGpu, restartForGpu } from './gpu-choice.svelte';

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  sent.length = 0;
  restarts.mockClear();
  gpu.restarting = false;
  await readGpu();
});

describe('choosing a graphics card', () => {
  it('goes back to Automatic when that is pressed right after a card', async () => {
    void chooseGpu(big.key);
    void chooseGpu(null);
    // One at a time.
    expect(sent.map((s) => s.key)).toEqual([big.key]);
    await restartForGpu();
    expect(restarts).not.toHaveBeenCalled();
    sent[0].done();
    await settle();
    expect(sent.map((s) => s.key)).toEqual([big.key, null]);
    sent[1].done();
    await settle();
    expect(gpu.cards?.chosen).toBeNull();
    expect(gpu.saving).toBe(false);
    await restartForGpu();
    expect(restarts).toHaveBeenCalledOnce();
  });

  it('sends only the last of several', async () => {
    void chooseGpu(big.key);
    void chooseGpu(null);
    void chooseGpu(small.key);
    sent[0].done();
    await settle();
    expect(sent.map((s) => s.key)).toEqual([big.key, small.key]);
    sent[1].done();
    await settle();
    expect(gpu.cards?.chosen).toEqual(small);
  });

  it('shows the choice saved while the settings were opened again', async () => {
    void chooseGpu(big.key);
    void readGpu();
    await settle();
    sent[0].done();
    await settle();
    expect(gpu.cards?.chosen).toEqual(big);
  });

  it('shows what is kept when a choice is not', async () => {
    void chooseGpu(big.key);
    sent[0].done(true);
    await settle();
    expect(gpu.cards?.chosen).toBeNull();
    expect(gpu.saving).toBe(false);
  });
});
