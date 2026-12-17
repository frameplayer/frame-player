import { expect, it, vi } from 'vitest';

it('a first list that comes after the start screen gave up on it is known to be late, one in time is not', async () => {
  vi.useFakeTimers();
  for (const late of [false, true]) {
    vi.resetModules();
    const { pluginsCameLate, pluginsKnown, setActivePlugins } = await import('./sources');
    let settled = false;
    const wait = pluginsKnown(1500).then(() => (settled = true));
    if (!late) {
      setActivePlugins([]);
      // A list in time ends the wait at once, with no time gone by.
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
    }
    await vi.advanceTimersByTimeAsync(1600);
    await wait;
    setActivePlugins(['org.example.shelf']);
    expect(pluginsCameLate()).toBe(late);
  }
  vi.useRealTimers();
});
