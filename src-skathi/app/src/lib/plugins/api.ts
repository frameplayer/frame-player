/**
 * The plugin API's version, and what the player says about a plugin before it runs any of it.
 *
 * A plugin names one number, the version of the API it was written for (`api` in its manifest). The
 * player speaks every version from `PLUGIN_API_OLDEST` to `PLUGIN_API`; outside that the plugin stays
 * in the list with the reason and is not started. Inside one version the API only grows: a new call,
 * a new optional field, a new kind of view, each of which an older side ignores or shows as "not
 * available here", so a player update does not break a plugin and a plugin written against a newer
 * player still starts on an older one of the same version.
 *
 * Pure: nothing here reads a store or the host.
 */
import type { PluginInfo } from '$host/plugins';

/** The newest version of the plugin API this player speaks. */
export const PLUGIN_API = 1;
/** The oldest it still speaks. */
export const PLUGIN_API_OLDEST = 1;

/**
 * Where a plugin stands, in the order the settings ask:
 * - `broken`: the folder is not a package the player can read (`error` says why);
 * - `plugin-old`: written for an API this player no longer speaks: the plugin needs an update;
 * - `player-old`: written for an API newer than this player's: the player needs an update;
 * - `unapproved`: put into the plugins folder by hand, or changed since the viewer agreed to it;
 * - `off`, `on`.
 */
export type PluginStanding = 'broken' | 'plugin-old' | 'player-old' | 'unapproved' | 'off' | 'on';

export function standingOf(info: Pick<PluginInfo, 'error' | 'api' | 'approved' | 'enabled'>): PluginStanding {
  if (info.error) return 'broken';
  if (info.api < PLUGIN_API_OLDEST) return 'plugin-old';
  if (info.api > PLUGIN_API) return 'player-old';
  if (!info.approved) return 'unapproved';
  return info.enabled ? 'on' : 'off';
}

/** Whether the plugin's code may be started. */
export function mayRun(info: Pick<PluginInfo, 'error' | 'api' | 'approved' | 'enabled'>): boolean {
  return standingOf(info) === 'on';
}

/** Whether the switch can be turned at all: not for a folder that is no plugin, nor across an API gap. */
export function canSwitch(info: Pick<PluginInfo, 'error' | 'api' | 'approved' | 'enabled'>): boolean {
  const standing = standingOf(info);
  return standing === 'on' || standing === 'off' || standing === 'unapproved';
}

/**
 * The languages to look a text up in, for an interface in `locale`: the language itself, its
 * primary part (`pt` for `pt-BR`), then English, which every package has when it has any.
 */
export function languageOrder(locale: string): string[] {
  const primary = locale.split('-')[0];
  return [...new Set([locale, primary, 'en'])];
}

/** The plugin's name, description and section titles in the interface's language, else the manifest's. */
export function wordsOf(info: Pick<PluginInfo, 'name' | 'description' | 'sections' | 'labels'>, locale: string) {
  const order = languageOrder(locale)
    .map((lang) => info.labels[lang])
    .filter((l) => l !== undefined);
  const first = <T>(pick: (l: (typeof order)[number]) => T | null | undefined): T | undefined => {
    for (const labels of order) {
      const found = pick(labels);
      if (found !== null && found !== undefined && found !== '') return found;
    }
    return undefined;
  };
  return {
    name: first((l) => l.name) ?? info.name,
    description: first((l) => l.description) ?? info.description,
    section: (id: string): string => first((l) => l.sections[id]) ?? info.sections.find((s) => s.id === id)?.title ?? id,
  };
}

/** What an update adds to what the viewer already agreed to: hosts the installed version did not name. */
export function addedHosts(installed: Pick<PluginInfo, 'hosts' | 'userHosts'> | null, next: Pick<PluginInfo, 'hosts' | 'userHosts'>) {
  const had = new Set(installed?.hosts ?? []);
  return {
    hosts: next.hosts.filter((h) => !had.has(h)),
    userHosts: next.userHosts && !(installed?.userHosts ?? false),
  };
}
