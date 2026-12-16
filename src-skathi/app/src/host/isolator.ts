// The isolate a plugin's code runs in (`skathi:isolator`). What it is given is decided in one place, the
// page's `lib/plugins/grants.ts`, from the viewer's record of the plugin.
//
// The isolate's `name` is the plugin's id: `native:pluginapi` knows its caller by it
// (`plugins_module.rs`). The partition is the id too, so a plugin's cookies and cache are its own, and
// the host reads them for mpv (`pluginCookieHeader`) and for its pictures (`plugins/gate.rs`).
import { isolator, type Isolate, type IsolateOptions } from 'skathi:isolator';

import type { PluginLevel } from './plugins';

/** Whether this host can run plugins at a level, and why not. */
export function pluginLevelSupport(level: PluginLevel): { available: boolean; reason?: string } {
  const { available, reason } = isolator.supports(level);
  return { available, reason };
}

/** An isolate with the options the page's own `lib/plugins/grants.ts` wrote from the plugin's record. */
export const createIsolate = (options: IsolateOptions): Promise<Isolate> => isolator.create(options);
