// The isolate a plugin's code runs in. What it is given is decided in one place, `lib/plugins/grants.ts`,
// from the viewer's record of the plugin.
//
// The isolate's `name` is the plugin's id: `native:pluginapi` knows its caller by it (`plugins_module.rs`).
// The partition is the id too, so a plugin's cookies and cache are its own.
import { isolator, type Isolate, type IsolateOptions } from 'skathi:isolator';

import type { PluginLevel } from './plugins';

export function pluginLevelSupport(level: PluginLevel): { available: boolean; reason?: string } {
  const { available, reason } = isolator.supports(level);
  return { available, reason };
}

/** With the options `lib/plugins/grants.ts` wrote. */
export const createIsolate = (options: IsolateOptions): Promise<Isolate> => isolator.create(options);
