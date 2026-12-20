/**
 * A plugin offered by a link (`frameplayer2://plugin/install?…`, read by `pluginLinkFrom`): two
 * questions, and nothing fetched before the first is answered.
 *
 * 1. **The link only raises a question** — "A link asks to install a plugin from <host>" — with no
 *    default button. A web page can fire the scheme without a click once the browser was told to allow
 *    it always, so the link itself downloads nothing and reaches no server.
 * 2. After "Look at it" the host downloads the package (HTTPS, public addresses only, at most 16 MiB)
 *    and refuses it unless its files are the ones the link's hash, or the signed catalog index, names
 *    (`plugins/fetch.rs`); for a GitHub repository (`?github=`) it first asks GitHub for the latest
 *    release, and the file is held to the digest GitHub gives. Then the consent sheet a file gets, with where it came from: "From the Frame
 *    Player catalog" only when the host found these very files in the signed index.
 *
 * A `.fpplugin` from the system (`setAsidePackages`) skips the first question: opening a file is the
 * viewer's own act. Its sheet is the one Settings shows for "Choose a file…".
 *
 * Installed by the hash the viewer was shown, switched on only if they said so. Refused: a link while a question is up, one
 * soon after a no and more than a few a minute (`LinkLimit`); in a window that runs no plugins; and by the
 * host, an older version than the one installed and a plugin in developer mode.
 */
import { openSettingsAt, setPluginDownloadShown } from '$lib/overlays.svelte';
import { invite, type PluginLink } from '$lib/sync/link.svelte';

import { LinkLimit } from './link-limit';
import type { PluginCard } from './card';
import { askAboutLink, catalogCardOf, holdQuestions, installFromLink, installPlugin, plugins, tellAboutLink, type Installed } from './runtime.svelte';

class LinkInstall {
  /// While a link's package is being downloaded: the host it comes from ('' for the catalog). The
  /// page shows it until the sheet is up.
  fetching = $state<string | null>(null);
  /// While a catalog link's card is read from the signed index, before its question.
  reading = $state(false);
  /// From a link's first question to the end of its installation: a package file that arrives meanwhile
  /// waits, or it could reach its own sheet between "Look at it" and the download and take the link's.
  linking = $state(false);
  /// A `.fpplugin` the system handed the player (a double-click, Open With, a drop), waiting for the
  /// page: at a cold start it arrives before plugins are read.
  file = $state<string | null>(null);
  /// From a system file's installation to the end of its failure notice: the next file waits, or starting
  /// it would clear `plugins.error` before the notice reads it. A link meanwhile is refused, as it is
  /// while any question is up (the top of this file).
  filing = $state(false);
}

export const linkInstall = new LinkInstall();
// Escape leaves everything under the download sheet alone while it stands (`closeTopmost`).
setPluginDownloadShown(() => linkInstall.fetching !== null || linkInstall.reading);

const limit = new LinkLimit();

/** How many times a catalog link's question is asked over a listing that keeps changing under it. */
const MAX_ROUNDS = 3;

/** The host of an address: all a `?url=` question says of where the plugin comes from. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Puts a link's questions, or drops the link (see the top of this file). */
export async function offerPluginLink(link: PluginLink): Promise<void> {
  if (!plugins.available || plugins.ask || plugins.busy || plugins.picking || linkInstall.fetching !== null || linkInstall.reading || linkInstall.linking || linkInstall.filing) return;
  if (!limit.take()) return;
  let declined = true;
  let deferred = false;
  linkInstall.linking = true;
  // A certificate question meanwhile would take the place of the link's own, and end it unseen.
  const release = holdQuestions();
  try {
    // A catalog link's question is asked again while the signed index lists another release than the
    // card pressed on (`relisted`): a press is for the release it showed, never for whatever comes next.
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
        // A file picked from detached Settings while the card was read (its window has no backdrop): the
        // picked file's sheet comes first, and the link is offered again when it is installed, whether its
        // card came or failed: a notice up now would take the sheet's place as a question would. The retry
        // is the attempt that counts against the limit, not this one as well (`deferred`).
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
  // Kept while the viewer picks a file for "Install from a file…" and while it is installed: this effect
  // runs again when that ends, and the picked file's sheet comes first.
  // And while an automatic update is put in place, which the viewer does not see.
  if (!link || plugins.picking || plugins.updating) return;
  invite.plugin = null;
  void offerPluginLink(link);
}

/** The list shows it there, and is where one installed switched off is switched on. */
function afterwards(ended: Installed): void {
  if (ended === 'installed') openSettingsAt('plugins');
}

/** Whether a path is a plugin package rather than something to play. */
export const isPluginPackage = (path: string): boolean => /\.fpplugin$/i.test(path);

/**
 * Files from the system, the packages taken aside: the last of them waits for its sheet, and what is
 * left is for the player to open.
 */
export function setAsidePackages(paths: readonly string[]): string[] {
  const package_ = paths.findLast(isPluginPackage);
  if (package_) linkInstall.file = package_;
  return paths.filter((path) => !isPluginPackage(path));
}

/** The page's standing effect: a package from the system gets the sheet, once. */
export function takePluginFile(): void {
  const path = linkInstall.file;
  // Kept while something else is asked or under way: the file was the system's only delivery of it,
  // and this effect runs again when they end.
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
