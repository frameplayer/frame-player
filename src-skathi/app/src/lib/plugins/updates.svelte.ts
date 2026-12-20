/**
 * Updates of the installed plugins, from the signed catalog index.
 *
 * Once a day, and when asked (Settings → Plugins), the host reads the whole index and answers which installed
 * plugins it lists a later release of (`native:plugins` `catalogUpdates`): the same request from everybody, so
 * the site is never told which plugins a viewer has. No request is made while there is no plugin it could be
 * about. A plugin outside the catalog is never looked for: its author's releases are reviewed by nobody, and
 * asking for them would say who has it.
 *
 * What is found is offered on the plugin's row and page; the press (`updatePlugin`) ends at the same sheet as
 * any installation. With "Update plugins automatically" on, a plugin that came from the catalog is updated
 * without a question when the new version asks for nothing new (`updateQuietly`); every other one waits for
 * the press. Off by default: an update is new code of somebody else's.
 */
import { costlyConnection } from '$host/network';

import type { PluginCard } from './card';
import { linkInstall } from './link-install.svelte';
import { logLine } from './log';
import { catalogCardOf, holdQuestions, installFromLink, pluginById, plugins, updateQuietly } from './runtime.svelte';
import { seam } from './seam';
import type { PluginRecord } from './types';

const DAY_MS = 24 * 60 * 60_000;
/** How often what is due is looked at: a check a day after the last, an update that could not be made yet. */
export const TICK_MS = 10 * 60_000;
/** The player's start is left to the player. */
export const FIRST_MS = 60_000;
/** After a check, or an automatic update, that failed. */
const RETRY_MS = 60 * 60_000;
/** A listing that keeps changing under the press is given up on. */
const MAX_ROUNDS = 3;

const AUTO_KEY = 'frameplayer.pluginUpdatesAuto';
const FOUND_KEY = 'frameplayer.pluginUpdates';

/** A later release the catalog lists. */
export interface PluginUpdate {
  id: string;
  version: string;
  /** The version it was found for: with another installed, it is no offer. */
  installed: string;
  package: string;
  hash: string;
  /** It needs the viewer's answer: not downloaded again to find that out while the permissions they withhold are these (`withheld`). */
  asks?: string;
}

/** What the host, or the store, says was found; anything that is not an update is left out. */
export function readUpdates(raw: unknown): PluginUpdate[] {
  if (!Array.isArray(raw)) return [];
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 4096;
  return raw.flatMap((u: Partial<PluginUpdate> | null) =>
    u && text(u.id) && text(u.version) && text(u.installed) && text(u.package) && text(u.hash)
      ? [{ id: u.id, version: u.version.slice(0, 40), installed: u.installed, package: u.package, hash: u.hash, ...(typeof u.asks === 'string' ? { asks: u.asks } : {}) }]
      : [],
  );
}

const withheld = (plugin: PluginRecord): string => (plugin.refused ?? []).join(' ');

/** How long ago; a clock set back leaves a time in the future, which says nothing. */
const since = (then: number): number => (then > Date.now() ? Infinity : Date.now() - then);

function stored(): { at: number; found: PluginUpdate[] } {
  try {
    const kept = JSON.parse(localStorage.getItem(FOUND_KEY) ?? '{}') as { at?: unknown; found?: unknown } | null;
    return { at: typeof kept?.at === 'number' ? kept.at : 0, found: readUpdates(kept?.found) };
  } catch {
    return { at: 0, found: [] };
  }
}

function storedAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) === '1';
  } catch {
    return false;
  }
}

class PluginUpdates {
  auto = $state(storedAuto());
  found = $state.raw<PluginUpdate[]>([]);
  /** A check asked for by hand is under way, and what the last one answered. */
  checking = $state(false);
  checked = $state<'done' | 'failed' | null>(null);
}

export const pluginUpdates = new PluginUpdates();

/** The last check that was answered. */
let at = 0;
let failedAt = 0;
/** When an automatic update last failed, by the release's hash. */
const failed = new Map<string, number>();

function keep(): void {
  try {
    localStorage.setItem(FOUND_KEY, JSON.stringify({ at, found: pluginUpdates.found }));
  } catch {
    // It holds for this run.
  }
}

/** The update offered for this plugin, or null. */
export function updateOf(plugin: PluginRecord): PluginUpdate | null {
  if (plugin.dev || plugin.problem) return null;
  return pluginUpdates.found.find((u) => u.id === plugin.manifest.id && u.installed === plugin.manifest.version) ?? null;
}

/** Something the catalog could have an update for. */
export const checkable = (): boolean => plugins.available && plugins.list.some((p) => !p.dev && !p.problem);

let reading: Promise<boolean> | null = null;

/** One reading of the index, shared by whoever asks meanwhile; whether it was answered. */
function check(): Promise<boolean> {
  reading ??= (async () => {
    try {
      const host = seam.host;
      if (!host) return false;
      const found = readUpdates(await host.catalogUpdates());
      const before = pluginUpdates.found;
      pluginUpdates.found = found.map((u) => {
        const asks = before.find((b) => b.hash === u.hash && b.installed === u.installed)?.asks;
        return asks === undefined ? u : { ...u, asks };
      });
      at = Date.now();
      failedAt = 0;
      // A press that failed is answered by now.
      if (pluginUpdates.checked === 'failed') pluginUpdates.checked = 'done';
      keep();
      return true;
    } catch (e) {
      failedAt = Date.now();
      console.warn('[plugins] update check:', e);
      return false;
    } finally {
      reading = null;
    }
  })();
  return reading;
}

/** The settings' button. */
export async function checkPluginUpdates(): Promise<void> {
  if (pluginUpdates.checking || !checkable()) return;
  pluginUpdates.checking = true;
  pluginUpdates.checked = null;
  pluginUpdates.checked = (await check()) ? 'done' : 'failed';
  pluginUpdates.checking = false;
  await updateAll();
}

export function setPluginAutoUpdate(on: boolean): void {
  pluginUpdates.auto = on;
  try {
    if (on) localStorage.setItem(AUTO_KEY, '1');
    else localStorage.removeItem(AUTO_KEY);
  } catch {
    // The choice holds for this run.
  }
  if (on) void updateAll();
}

let updating = false;
const allowed = (): boolean => pluginUpdates.auto && !costlyConnection();

/** Every update that may be made without the viewer, one after another. One that cannot be now waits for the next tick. */
async function updateAll(): Promise<void> {
  if (updating) return;
  updating = true;
  try {
    for (const update of pluginUpdates.found) {
      // Asked again before each: the switch, the connection and the list may have changed meanwhile.
      const plugin = pluginById(update.id);
      if (!allowed()) return;
      if (!plugin?.catalog || !plugin.approved || update.asks === withheld(plugin) || updateOf(plugin) !== update) continue;
      if (since(failed.get(update.hash) ?? 0) < RETRY_MS) continue;
      try {
        const ended = await updateQuietly(update.id, { package: update.package, hash: update.hash }, allowed);
        if (ended === 'asks') {
          pluginUpdates.found = pluginUpdates.found.map((u) => (u.hash === update.hash && u.id === update.id ? { ...u, asks: withheld(plugin) } : u));
          keep();
        }
      } catch (e) {
        // The offer stays, and its press says what is wrong.
        failed.set(update.hash, Date.now());
        logLine(update.id, 'warn', `the update to ${update.version} was not installed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } finally {
    updating = false;
  }
}

const questionUp = (): boolean =>
  !!plugins.ask || plugins.busy || plugins.picking || linkInstall.fetching !== null || linkInstall.reading || linkInstall.linking || linkInstall.filing;

/**
 * The offer's press: the catalog's release is downloaded and its sheet put. No question before the download,
 * as a link has: the viewer pressed here, not on a page. What went wrong is `plugins.error`, which the
 * settings show.
 */
export async function updatePlugin(id: string): Promise<void> {
  if (!plugins.available || questionUp()) return;
  plugins.error = '';
  linkInstall.linking = true;
  const release = holdQuestions();
  try {
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      let card: PluginCard;
      linkInstall.reading = true;
      try {
        card = await catalogCardOf(id);
      } catch (e) {
        plugins.error = e instanceof Error ? e.message : String(e);
        return;
      } finally {
        linkInstall.reading = false;
      }
      linkInstall.fetching = '';
      const ended = await installFromLink({ kind: 'catalog', id }, card);
      linkInstall.fetching = null;
      if (ended !== 'relisted') return;
    }
  } finally {
    linkInstall.fetching = null;
    linkInstall.linking = false;
    release();
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;

async function tick(): Promise<void> {
  try {
    if (checkable() && since(at) >= DAY_MS && since(failedAt) >= RETRY_MS) await check();
    await updateAll();
  } finally {
    timer = setTimeout(() => void tick(), TICK_MS);
  }
}

/** From the page's start, after `initPlugins`: nothing in a window that runs no plugins. */
export function initPluginUpdates(): void {
  clearTimeout(timer);
  if (!plugins.available) return;
  ({ at, found: pluginUpdates.found } = stored());
  failedAt = 0;
  failed.clear();
  timer = setTimeout(() => void tick(), FIRST_MS);
}
