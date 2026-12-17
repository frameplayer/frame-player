/// A package offered before the host's list was ever read is not asked about against an empty one: a file
/// of its own, because the list is the module's.
import { expect, it, vi } from 'vitest';

import { installPlugin, plugins, refreshPlugins } from './runtime.svelte';
import { connectPlugins, type PluginHost } from './seam';

it('a list that could not be read is read again before the sheet, and without it nothing is asked', async () => {
  const inspect = vi.fn(async () => Promise.reject(new Error('looked at')));
  let list = async (): Promise<unknown[]> => Promise.reject(new Error('held'));
  connectPlugins({ host: { list: () => list(), inspect } as unknown as PluginHost, isolator: null, mountSurface: () => ({ apply() {}, moved() {}, destroy() {} }) } as never);
  plugins.available = true;
  await refreshPlugins();
  expect(plugins.loaded).toBe(true);
  await installPlugin('/packages/shelf.fpplugin');
  // Read against no list, an update would be asked about as a new plugin, switched off.
  expect(inspect).not.toHaveBeenCalled();
  expect(plugins.error).not.toBe('');

  const reads = vi.fn(async () => []);
  list = reads;
  await installPlugin('/packages/shelf.fpplugin');
  expect(reads).toHaveBeenCalled();
  expect(inspect).toHaveBeenCalled();
});
