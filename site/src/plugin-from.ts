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

/**
  What the repository's releases hold for the player, in its order (`latest` in src-skathi's
  plugins/github.rs): GitHub's latest release (`latest`, the answer of `releases/latest`, which may be a
  release its author pinned) when it is a full one with a `.fpplugin`; otherwise the newest release with
  one, a full one before a pre-release, of the last `RELEASES` (`list`). It only decides what the page
  says before the press: the player asks GitHub again and checks the file itself.
*/
export type Release = 'ready' | 'none' | 'several' | 'unusable'

export const RELEASES = 20

/** The most the player reads a package to (`MAX_ARCHIVE` in src-skathi's plugins/package.rs). */
const MAX_PACKAGE = 16 * 1024 * 1024
/** A digest as the player reads one (`parse_hash` in plugins/fetch.rs). */
const DIGEST = /^sha256:[0-9a-f]{64}$/i

type Shape = { draft?: unknown; prerelease?: unknown; assets?: unknown }
type Asset = { name: string; size?: unknown; digest?: unknown }

/** What one release says, or null when it has no package and the player looks further. */
function verdictOf(release: Shape): Release | null {
  const packages = (Array.isArray(release.assets) ? release.assets : []).filter((a): a is Asset => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.fpplugin'))
  if (!packages.length) return null
  if (packages.length > 1) return 'several'
  const [{ size, digest }] = packages
  // The player takes this one and refuses it: it does not go on to an older release.
  if ((typeof size === 'number' && size > MAX_PACKAGE) || (digest != null && !(typeof digest === 'string' && DIGEST.test(digest.trim())))) return 'unusable'
  return 'ready'
}

export function releaseOf(list: unknown, latest?: unknown): Release {
  if (latest && typeof latest === 'object' && !(latest as Shape).draft && !(latest as Shape).prerelease) {
    const verdict = verdictOf(latest as Shape)
    if (verdict) return verdict
  }
  const releases = (Array.isArray(list) ? list : []).filter((r): r is Shape => r && typeof r === 'object' && !r.draft)
  for (const prerelease of [false, true]) {
    for (const release of releases.filter((r) => Boolean(r.prerelease) === prerelease)) {
      const verdict = verdictOf(release)
      if (verdict) return verdict
    }
  }
  return 'none'
}

/** The link the button opens. The player asks first, and only then asks GitHub for the latest release. */
export const repositoryLink = (repository: string): string => `frameplayer2://plugin/install?github=${repository}`
