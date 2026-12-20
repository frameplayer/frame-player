/** Hands the plugin system what it stands on (`seam.ts`). Imported once, by the page. */
import { createIsolate, pluginLevelSupport } from '$host/isolator';
import {
  blankPluginLog, catalogCard, devPluginFolder, devPluginLink, pluginDevLinks, fetchCatalogPlugin, fetchGithubPlugin, fetchPluginLink, forgetFetchedPlugin, grantPluginOrigin, inspectPlugin, installFetchedPlugin,
  installPlugin, listPlugins, pinPluginOrigin, pluginCatalogUpdates, pluginCode, pluginFilmCookies, pluginFilmProxy, pluginPictures, pluginRefusals, privateAddresses, removePlugin,
  revokePluginOrigin, setPluginEnabled, setPluginLevel, setPluginPermission, type PluginFetched,
} from '$host/plugins';

import { choiceLists } from './grants';
import { codeOf, recordOf } from './host-shape';
import { connectPlugins, type FetchedPackage } from './seam';
import { mountSurface } from './ui/mount';

/** A download as the page's inspection: the same shape `inspect` gives for a file, "from" its address. */
function fetchedOf(fetched: PluginFetched): FetchedPackage {
  const { plugin, installed } = fetched;
  if (plugin.error) throw plugin.error;
  const { manifest, locales, hash } = recordOf(plugin);
  return {
    ticket: fetched.ticket,
    inspection: { manifest, locales, hash, from: fetched.url, installed: installed && recordOf(installed) },
    catalog: fetched.catalog === true,
    url: fetched.url,
  };
}

export function connect(): void {
  const runs = pluginLevelSupport('vm').available || pluginLevelSupport('process').available;
  connectPlugins({
    host: {
      list: async () => (await listPlugins()).map(recordOf),
      inspect: async (path) => {
        const { plugin, installed, incumbent } = await inspectPlugin(path);
        const { manifest, locales, hash } = recordOf(plugin);
        if (plugin.error) throw plugin.error;
        // A package that is not installed has no source of its own yet: it is the file being looked at.
        return { manifest, locales, hash, from: path.split(/[/\\]/).at(-1), installed: installed && recordOf(installed), incumbent };
      },
      install: async (path, hash, choice, incumbent, on) => {
        const { give, refuse } = choiceLists(choice);
        return recordOf(await installPlugin(path, hash, incumbent, give, refuse, on));
      },
      setEnabled: async (id, on, hash, choice) => {
        const { give, refuse } = choiceLists(choice);
        return recordOf(await setPluginEnabled(id, on, hash, give, refuse));
      },
      remove: removePlugin,
      source: async (id) => codeOf(await pluginCode(id)),
      grantOrigin: grantPluginOrigin,
      revokeOrigin: revokePluginOrigin,
      privateAddresses,
      pinOrigin: pinPluginOrigin,
      setLevel: setPluginLevel,
      setPermission: setPluginPermission,
      filmCookies: pluginFilmCookies,
      pictures: pluginPictures,
      filmProxy: pluginFilmProxy,
      refusals: pluginRefusals,
      blankLog: blankPluginLog,
      devLinks: pluginDevLinks,
      devLink: async (id, path, reload) => recordOf(await devPluginLink(id, path, reload)),
      devFolder: async (path) => recordOf(await devPluginFolder(path)),
      fetchLink: async (url, hash) => fetchedOf(await fetchPluginLink(url, hash)),
      fetchGithub: async (repository) => fetchedOf(await fetchGithubPlugin(repository)),
      fetchCatalog: async (id, shown) => fetchedOf(await fetchCatalogPlugin(id, shown.hash, shown.package)),
      catalogCard,
      catalogUpdates: pluginCatalogUpdates,
      installFetched: async (ticket, hash, choice, on) => {
        const { give, refuse } = choiceLists(choice);
        return recordOf(await installFetchedPlugin(ticket, hash, give, refuse, on));
      },
      forgetFetched: forgetFetchedPlugin,
    },
    isolator: runs ? { create: createIsolate, supports: pluginLevelSupport } : null,
    mountSurface,
  });
}
