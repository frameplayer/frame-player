/**
 * Developer mode (Settings → Plugins): while it is on, the player reads what `fp-plugin dev` registered
 * (`src/plugins/dev_links.rs`) every `POLL_MS`, asks once about a folder it does not run yet, and loads
 * each new build of one it does (`loadDevLink`: the record read again, the isolate ended and, when its
 * page is open, started again in the same place). Off, nothing is read. What is done is `dev-links.ts`;
 * whether the record still allows it is the host's to say as it writes (`Store::dev_link`).
 *
 * Only in the window that runs plugins (`plugins.available`), and never over another question, a pick or
 * an installation under way: asked before every step, since each wait lets one start. The next look
 * comes in a moment. A look that outlived a switch of the mode (`turn`) does nothing more.
 */
import { t } from '$lib/i18n.svelte';

import { devKey, devSteps, readDevLinks } from './dev-links';
import { linkInstall } from './link-install.svelte';
import { askAboutDevFolder, loadDevLink, plugins, tellAboutLink } from './runtime.svelte';
import { seam } from './seam';

const KEY = 'frameplayer.pluginDevMode';
export const POLL_MS = 700;

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class DevMode {
  on = $state(read());
}

export const devMode = new DevMode();

/** The build last handled, by `devKey`; and the folders the viewer said no to, until the player ends. */
const seen = new Map<string, string>();
const declined = new Set<string>();
/** A build whose load failed, and how often: tried again at the next looks, up to `TRIES`. */
const failed = new Map<string, { build: string; tries: number }>();
const TRIES = 3;
let timer: ReturnType<typeof setTimeout> | undefined;
let looking = false;
/** Counts the switches of the mode: a look started before the last one ends at its next step. */
let turn = 0;

export function setPluginDevMode(on: boolean): void {
  devMode.on = on;
  turn++;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // not kept past this run
  }
  // Switched on again: every folder is looked at anew, a "no" included.
  seen.clear();
  declined.clear();
  failed.clear();
  schedule(0);
}

/** From the page's start, after `initPlugins`. */
export function initPluginDevMode(): void {
  schedule(0);
}

function schedule(ms = POLL_MS): void {
  clearTimeout(timer);
  timer = devMode.on ? setTimeout(() => void tick(), ms) : undefined;
}

const quiet = (): boolean =>
  plugins.available && plugins.loaded && !plugins.busy && !plugins.picking && !plugins.ask
  && linkInstall.fetching === null && !linkInstall.reading && !linkInstall.linking && !linkInstall.filing;

async function tick(): Promise<void> {
  if (looking) return;
  looking = true;
  try {
    if (devMode.on && quiet()) await look();
  } finally {
    looking = false;
    schedule();
  }
}

async function look(): Promise<void> {
  const host = seam.host;
  if (!host) return;
  const mine = turn;
  const may = () => mine === turn && devMode.on && quiet();
  const links = readDevLinks(await host.devLinks().catch(() => null));
  if (mine !== turn) return;
  const steps = devSteps(links, seen, declined);
  for (const link of steps.skip) seen.set(devKey(link), link.build);
  for (const link of steps.reload) {
    if (!may()) return;
    await loadDevLink(link.id, link.path, true);
    if (mine !== turn) return;
    const key = devKey(link);
    // Seen once loaded; a failure (files half written, a refusal) is tried again a few times, then left for the next build.
    const tries = failed.get(key)?.build === link.build ? failed.get(key)!.tries + 1 : 1;
    if (plugins.error && tries < TRIES) failed.set(key, { build: link.build, tries });
    else {
      failed.delete(key);
      seen.set(key, link.build);
    }
  }
  const ask = steps.ask;
  if (!ask || !may()) return;
  const yes = await askAboutDevFolder(ask.id, ask.path);
  if (!yes) {
    if (mine === turn) declined.add(devKey(ask));
    return;
  }
  // A yes overtaken by something else (the mode switched, an installation begun) is asked again later.
  if (!may()) return;
  seen.set(devKey(ask), ask.build);
  await loadDevLink(ask.id, ask.path, false);
  // A load that outlived a switch of the mode records nothing: the new turn looks at everything anew.
  if (!plugins.error || mine !== turn) return;
  // Refused (the id is an installed plugin's, the folder holds another): not asked again at every save.
  declined.add(devKey(ask));
  await tellAboutLink(t('plugin.dev_failed', { id: ask.id, error: plugins.error }));
}
