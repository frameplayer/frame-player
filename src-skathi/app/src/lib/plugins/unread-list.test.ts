/// A list that was never read says of no plugin that it is gone: a file of its own, because the list is the module's.
import { expect, it, vi } from 'vitest';

import { installPlugin, plugins, refreshPlugins } from './runtime.svelte';
import { connectPlugins, type PluginHost } from './seam';

it('a removal left half done purges nothing until the host has said which plugins there are', async () => {
  const positions = JSON.stringify({ 'plugin://org.example.shelf/_/1': { pos: 600, dur: 6000, ts: 1 } });
  localStorage.setItem('frameplayer.pluginsLeaving', '["org.example.shelf"]');
  localStorage.setItem('frameplayer.positions', positions);
  const inspect = vi.fn(async () => Promise.reject(new Error('looked at')));
  let list = async (): Promise<unknown[]> => Promise.reject(new Error('held'));
  connectPlugins({ host: { list: () => list(), inspect } as unknown as PluginHost, isolator: null, mountSurface: () => ({ apply() {}, moved() {}, destroy() {} }) } as never);
  plugins.available = true;
  await refreshPlugins();
  await installPlugin('/packages/other.fpplugin');
  expect(inspect).not.toHaveBeenCalled();
  expect(plugins.error).not.toBe('');
  expect(localStorage.getItem('frameplayer.positions')).toBe(positions);

  list = async () => [];
  await installPlugin('/packages/other.fpplugin');
  expect(inspect).toHaveBeenCalled();
  expect(localStorage.getItem('frameplayer.positions')).not.toContain('org.example.shelf');
});
