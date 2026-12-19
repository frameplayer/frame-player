/*
  `/plugins/install#<owner>/<repository>` (views/PluginFrom.astro): the one address an author outside the
  catalog can put in a README. What it names stands after `#`, so it never reaches the server.
*/
import blocked from './plugin-blocked.json' with { type: 'json' }

/** `<owner>/<repository>` as GitHub allows them, and as the player reads them (`PLUGIN_REPOSITORY`, src-skathi's link.svelte.ts). */
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/

export type Named = { kind: 'repository'; repository: string } | { kind: 'blocked' } | { kind: 'none' }

/** What the address's fragment names. GitHub does not tell capitals apart, and neither does the list of what is taken off. */
export function namedBy(fragment: string, off: readonly string[] = blocked): Named {
  let text = fragment.replace(/^#/, '')
  try {
    text = decodeURIComponent(text)
  } catch {
    // Kept as it came: it is no repository then.
  }
  text = text.trim().replace(/\/$/, '')
  if (!REPOSITORY.test(text)) return { kind: 'none' }
  const name = text.toLowerCase()
  // A whole owner is written `owner/*`.
  if (off.some((o) => o.toLowerCase() === name || o.toLowerCase() === `${name.split('/')[0]}/*`)) return { kind: 'blocked' }
  return { kind: 'repository', repository: text }
}

/** The link the button opens. The player asks first, and only then asks GitHub for the latest release. */
export const repositoryLink = (repository: string): string => `frameplayer2://plugin/install?github=${repository}`
