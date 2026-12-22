/** The reminder that a chosen network is not here: once a film, never over a menu. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = { fails: false };
vi.mock('./neural.svelte', () => {
  const neural = { known: true, installed: false, removing: false, progress: null as number | null, error: null as string | null };
  return {
    neural,
    installNeural: async () => {
      if (net.fails) neural.error = 'no';
      else neural.installed = true;
    },
  };
});
// It imports the engine's own module, which only the built page has.
vi.mock('./overlays.svelte', () => ({ overlays: { ctxAt: null } }));
vi.mock('./upscale.svelte', () => ({ upscale: { neuralChosen: true } }));

import { neural } from './neural.svelte';
import { neuralHint, neuralHintGet, neuralHintLook } from './neural-hint.svelte';
import { player } from './player.svelte';
import { upscale } from './upscale.svelte';

let n = 0;
let film = '';
beforeEach(() => {
  vi.useFakeTimers();
  player.filename = 'a.mkv';
  film = `/films/${n++}.mkv`;
  Object.assign(neural, { installed: false, error: null, progress: null });
  (upscale as { neuralChosen: boolean }).neuralChosen = true;
  net.fails = false;
  neuralHint.says = null;
});

describe('the reminder that AnimeJaNai is not downloaded', () => {
  it('waits for the menu to close, and comes once for a film', () => {
    neuralHintLook(film, true);
    expect(neuralHint.says).toBeNull();
    neuralHintLook(film, false);
    expect(neuralHint.says).toBe('missing');
    vi.advanceTimersByTime(10_000);
    expect(neuralHint.says).toBeNull();
    neuralHintLook(film, false);
    expect(neuralHint.says).toBeNull();
  });

  it('goes when another model is chosen', () => {
    neuralHintLook(film, false);
    (upscale as { neuralChosen: boolean }).neuralChosen = false;
    neuralHintLook(film, false);
    expect(neuralHint.says).toBeNull();
  });

  it('says what came of the download', async () => {
    neuralHintLook(film, false);
    net.fails = true;
    await neuralHintGet();
    expect(neuralHint.says).toBe('failed');
    net.fails = false;
    neural.error = null;
    await neuralHintGet();
    expect(neuralHint.says).toBe('done');
    vi.advanceTimersByTime(3_000);
    expect(neuralHint.says).toBeNull();
  });
});
