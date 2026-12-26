/**
 * A plugin offered by a link (`frameplayer2://plugin/install?…`, read by `pluginLinkFrom`): two questions,
 * and nothing fetched before the first is answered.
 *
 * 1. **The link only raises a question**, with no default button. A web page can fire the scheme without a
 * click once the browser was told to allow it always, so the link itself downloads nothing and reaches no
 * server.
 * 2. After "Look at it" the host downloads the package (HTTPS, public addresses only, at most 16 MiB) and
 * refuses it unless its files are the ones the link's hash, or the signed catalog index, names
 * (`plugins/fetch.rs`); for `?github=` the file is held to the digest GitHub gives for the latest release.
 * Then the consent sheet, which says "From the Frame Player catalog" only when the host found these very
 * files in the signed index.
 *
 * A `.fpplugin` from the system (`setAsidePackages`) skips the first question: opening a file is the viewer's
 * own act.
 *
 * Installed by the hash the viewer was shown, switched on only if they said so. Refused: a link while a
 * question is up, one soon after a no and more than a few a minute (`LinkLimit`); in a window that runs no
 * plugins; and by the host, an older version than the one installed and a plugin in developer mode.
 */
import { openSettingsAt, setPluginDownloadShown } from '$lib/overlays.svelte';
import { invite, type PluginLink } from '$lib/sync/link.svelte';

import { LinkLimit } from './link-limit';
import type { PluginCard } from './card';
import { askAboutLink, catalogCardOf, holdQuestions, installFromLink, installPlugin, plugins, tellAboutLink, type Installed } from './runtime.svelte';

class LinkInstall {
  /// The host a link's package is being downloaded from ('' for the catalog).
  fetching = $state<string | null>(null);
  /// A catalog link's card is being read from the signed index, before its question.
  reading = $state(false);
  /// From a link's first question to the end of its installation. A package file that arrives meanwhile waits,
  /// or its sheet could take the link's place between "Look at it" and the download.
  linking = $state(false);
  /// A `.fpplugin` the system handed the player, waiting: at a cold start it arrives before plugins are read.
  file = $state<string | null>(null);
  /// From a system file's installation to the end of its failure notice: starting the next file would clear
  /// `plugins.error` before the notice reads it.
  filing = $state(false);
}

export const linkInstall = new LinkInstall();
// Escape leaves everything under the download sheet alone while it stands (`closeTopmost`).
setPluginDownloadShown(() => linkInstall.fetching !== null || linkInstall.reading);

const limit = new LinkLimit();

/** How often a catalog link's question is asked over a listing that keeps changing under it. */
const MAX_ROUNDS = 3;

/** The host of an address: all a `?url=` question says of where the plugin comes from. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Puts a link's questions, or drops the link. */
export async function offerPluginLink(link: PluginLink): Promise<void> {
  if (!plugins.available || plugins.ask || plugins.busy || plugins.picking || linkInstall.fetching !== null || linkInstall.reading || linkInstall.linking || linkInstall.filing) return;
  if (!limit.take()) return;
  let declined = true;
  let deferred = false;
  linkInstall.linking = true;
  // A certificate question meanwhile would end the link's own unseen.
  const release = holdQuestions();
  try {
    // Asked again while the signed index lists another release than the card pressed on (`relisted`): a press
    // is for the release it showed.
    for (let round = 1; ; round++) {
      let card: PluginCard | null = null;
      if (link.kind === 'catalog') {
        let failure: string | null = null;
        linkInstall.reading = true;
        try {
          card = await catalogCardOf(link.id);
        } catch (e) {
          failure = e instanceof Error ? e.message : String(e);
        } finally {
          linkInstall.reading = false;
        }
        // A file picked from detached Settings while the card was read: its sheet comes first, and the link
        // is offered again after it, whether its card came or failed (a notice now would take the sheet's
        // place). The retry is the attempt that counts against the limit (`deferred`).
        if (plugins.picking) {
          deferred = true;
          invite.plugin ??= link;
          return;
        }
        if (failure !== null) {
          declined = false;
          limit.shown();
          await tellAboutLink(failure);
          return;
        }
      }
      if (round === 1) limit.shown();
      if (!(await askAboutLink(link, card))) return;
      linkInstall.fetching = link.kind === 'catalog' ? '' : link.kind === 'github' ? 'github.com' : hostOf(link.url);
      const ended = await installFromLink(link, card);
      linkInstall.fetching = null;
      if (ended === 'relisted' && round < MAX_ROUNDS) continue;
      if (ended === 'failed' || ended === 'relisted') {
        declined = false;
        if (plugins.error) await tellAboutLink(plugins.error);
        return;
      }
      declined = ended === 'declined';
      afterwards(ended);
      return;
    }
  } finally {
    linkInstall.fetching = null;
    linkInstall.linking = false;
    release();
    if (deferred) limit.deferred();
    else limit.done(declined);
  }
}

/** The page's standing effect: a link that arrived is taken and offered once. */
export function takePluginLink(): void {
  const link = invite.plugin;
  // Kept while a picked file is chosen and installed, and during an automatic update, which the viewer does
  // not see: this effect runs again when that ends.
  if (!link || plugins.picking || plugins.updating) return;
  invite.plugin = null;
  void offerPluginLink(link);
}

function afterwards(ended: Installed): void {
  if (ended === 'installed') openSettingsAt('plugins');
}

/** Whether a path is a plugin package rather than something to play. */
export const isPluginPackage = (path: string): boolean => /\.fpplugin$/i.test(path);

/** Files from the system: the last package waits for its sheet, and the rest is for the player to open. */
export function setAsidePackages(paths: readonly string[]): string[] {
  const package_ = paths.findLast(isPluginPackage);
  if (package_) linkInstall.file = package_;
  return paths.filter((path) => !isPluginPackage(path));
}

/** The page's standing effect: a package from the system gets the sheet, once. */
export function takePluginFile(): void {
  const path = linkInstall.file;
  // Kept, not dropped: the system delivers the file once, and this effect runs again when the rest ends.
  if (!path || !plugins.available || plugins.ask || plugins.busy || plugins.picking || linkInstall.fetching !== null || linkInstall.reading || linkInstall.linking || linkInstall.filing) return;
  linkInstall.file = null;
  linkInstall.filing = true;
  void (async () => {
    try {
      const ended = await installPlugin(path);
      if (ended === 'failed' && plugins.error) await tellAboutLink(plugins.error);
      afterwards(ended);
    } finally {
      linkInstall.filing = false;
    }
  })();
}
