import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AwakeKeeper } from './keep-awake';

/// A system that answers when it is told to.
const asked: { grant: () => void; refuse: () => void; gone: () => void; release: ReturnType<typeof vi.fn<() => void>> }[] = [];
const ask = (gone: () => void) =>
  new Promise<{ release(): void }>((resolve, reject) => {
    const release = vi.fn<() => void>();
    asked.push({ grant: () => resolve({ release }), refuse: () => reject(new Error('NotAllowedError')), gone, release });
  });
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  asked.length = 0;
});

describe('the display kept on', () => {
  it('asks once, and gives it back on pause', async () => {
    const k = new AwakeKeeper(ask);
    k.want(true);
    k.want(true);
    asked[0].grant();
    await settle();
    k.want(true);
    expect(asked).toHaveLength(1);
    k.want(false);
    expect(asked[0].release).toHaveBeenCalledOnce();
  });

  it('gives back an answer that came after the pause', async () => {
    const k = new AwakeKeeper(ask);
    k.want(true);
    k.want(false);
    asked[0].grant();
    await settle();
    expect(asked[0].release).toHaveBeenCalledOnce();
  });

  it('keeps one hold through a pause and a play while the system was thinking', async () => {
    const k = new AwakeKeeper(ask);
    k.want(true);
    k.want(false);
    k.want(true);
    asked[0].grant();
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0].release).not.toHaveBeenCalled();
  });

  it('asks again after the engine took it away', async () => {
    const k = new AwakeKeeper(ask);
    k.want(true);
    asked[0].grant();
    await settle();
    asked[0].gone();
    k.want(false);
    k.want(true);
    expect(asked).toHaveLength(2);
    expect(asked[0].release).not.toHaveBeenCalled();
  });

  it('does not ask in a loop after a refusal, and asks at the next play', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const k = new AwakeKeeper(ask);
    k.want(true);
    asked[0].refuse();
    await settle();
    expect(asked).toHaveLength(1);
    k.want(false);
    k.want(true);
    expect(asked).toHaveLength(2);
  });

  it('asks once more when the refusal is of a request from before the window came back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const k = new AwakeKeeper(ask);
    k.want(true);
    k.want(false);
    k.want(true);
    asked[0].refuse();
    await settle();
    expect(asked).toHaveLength(2);
    asked[1].refuse();
    await settle();
    expect(asked).toHaveLength(2);
  });
});
