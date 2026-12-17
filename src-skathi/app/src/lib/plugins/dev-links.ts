/**
 * Developer mode's decisions, pure: what to do with the registrations `fp-plugin dev` wrote
 * (`src/plugins/dev_links.rs`), given what was done with them already. The loop is `dev-mode.svelte.ts`.
 *
 * - A folder the record runs the plugin from, switched on (`known: 'on'`, said by the host from its state),
 *   is loaded again at every new build; the host asks the record again as it loads (`Store::dev_link`).
 * - One it runs from, switched off by the viewer, is left alone: a build does not switch it back on.
 * - Any other folder is asked about, one at a time; a "no", or a yes the host then refused, holds for that
 *   folder until the player ends or developer mode is switched again.
 */

export interface DevLink {
  id: string;
  path: string;
  build: string;
  known: 'on' | 'off' | 'no';
}

/** What the host answered, only what reads well. */
export function readDevLinks(raw: unknown): DevLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const l = r as Partial<DevLink> | null;
    return l && typeof l.id === 'string' && typeof l.path === 'string' && typeof l.build === 'string' && l.id && l.path && l.build
      ? [{ id: l.id, path: l.path, build: l.build, known: l.known === 'on' || l.known === 'off' ? l.known : 'no' }]
      : [];
  });
}

/** One plugin's one folder: a "no" and a build are remembered by it. */
export const devKey = (link: Pick<DevLink, 'id' | 'path'>): string => `${link.id}\n${link.path}`;

export interface DevSteps {
  /** Loaded again now; their builds are taken as seen. */
  reload: DevLink[];
  /** Asked about now, when nothing else is. */
  ask: DevLink | null;
  /** Taken as seen without anything done: a plugin that runs from the folder, switched off. */
  skip: DevLink[];
}

/** `seen`: the build last handled, by `devKey`. `declined`: the folders not to ask about again. */
export function devSteps(links: DevLink[], seen: ReadonlyMap<string, string>, declined: ReadonlySet<string>): DevSteps {
  const steps: DevSteps = { reload: [], ask: null, skip: [] };
  for (const link of links) {
    const key = devKey(link);
    if (seen.get(key) === link.build || declined.has(key)) continue;
    if (link.known === 'on') steps.reload.push(link);
    else if (link.known === 'off') steps.skip.push(link);
    else if (!steps.ask) {
      steps.ask = link;
    }
  }
  return steps;
}
