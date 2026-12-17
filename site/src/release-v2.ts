import { GITHUB, reachable } from './release.ts'

/**
 * Where version 2's download links point, resolved once at build time — the
 * counterpart of `release.ts` for the beta (`release-v2.yml` publishes it).
 *
 * Every beta is in two places. The GitHub pre-release carries the version in
 * each name:
 *
 *     Frame.Player.2-<version>.dmg                   macOS (Apple Silicon)
 *     FramePlayer2-<version>-win-x64-Setup.exe       the Windows installer
 *     FramePlayer2-<version>-win-x64-Portable.zip    the portable build
 *
 * …and the update bucket keeps the newest one under names that never change
 * (`osx-arm64/Frame Player 2.dmg`, `win-x64/FramePlayer2-win-Setup.exe`,
 * `win-x64/FramePlayer2-win-Portable.zip`), uploaded uncached. Which version is
 * newest is the Velopack feed's to say (`win-x64/releases.win-x64-stable.json`),
 * which the release uploads after the files it names.
 *
 * The betas are pre-releases, so `/releases/latest` is version 1's and cannot
 * stand in for them: without the feed (a local build, a preview, a fork) every
 * link goes to the releases list, where the newest beta is on top. A release
 * file that does not answer falls back to its release's page, then to the list.
 *
 * The bucket's names hold whichever beta is newest, so a visitor the bucket
 * serves first is current even before the site is rebuilt; the release
 * workflow rebuilds it anyway, which is what moves the GitHub links on.
 */
export const RELEASES_LIST_V2 = `${GITHUB}/releases`

export type V2File = 'windows' | 'portable' | 'macos'

export interface ReleaseV2 {
  /** The newest beta the feed lists, or null without the feed. */
  version: string | null
  github: Record<V2File, string>
  /** The bucket's stable copies, each only when it answered; missing → GitHub. */
  bucket: Partial<Record<V2File, string>>
}

/** The addresses that stay put across betas; the worker and `_redirects` answer them. */
export const DOWNLOAD_PATHS_V2: Record<V2File, string> = {
  windows: '/download/v2/windows',
  portable: '/download/v2/windows-portable',
  macos: '/download/v2/macos',
}

/** Each file's name in the bucket (under its platform's folder) and on the release. */
const FILES: Record<V2File, { bucket: string; release: (version: string) => string }> = {
  windows: { bucket: 'win-x64/FramePlayer2-win-Setup.exe', release: (v) => `FramePlayer2-${v}-win-x64-Setup.exe` },
  portable: { bucket: 'win-x64/FramePlayer2-win-Portable.zip', release: (v) => `FramePlayer2-${v}-win-x64-Portable.zip` },
  macos: { bucket: 'osx-arm64/Frame%20Player%202.dmg', release: (v) => `Frame.Player.2-${v}.dmg` },
}

/**
 * Semantic-version order, pre-releases included: `2.0.0-beta.100` after
 * `2.0.0-beta.99`, and a release after its own pre-releases.
 */
export function compareVersions(a: string, b: string): number {
  const [coreA, preA] = splitVersion(a)
  const [coreB, preB] = splitVersion(b)
  const core = compareParts(coreA, coreB)
  if (core !== 0) return core
  if (preA === null || preB === null) return preA === preB ? 0 : preA === null ? 1 : -1
  return compareParts(preA, preB)
}

function splitVersion(v: string): [string[], string[] | null] {
  const plain = v.split('+')[0]!
  const dash = plain.indexOf('-')
  return dash < 0 ? [plain.split('.'), null] : [plain.slice(0, dash).split('.'), plain.slice(dash + 1).split('.')]
}

function compareParts(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1
    const nx = /^\d+$/.test(x) ? Number(x) : null
    const ny = /^\d+$/.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx < ny ? -1 : 1
    } else if (nx !== null || ny !== null) {
      return nx !== null ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** The newest version a Velopack feed lists, or null when it lists none. */
export function newestInFeed(feed: unknown): string | null {
  const assets = (feed as { Assets?: unknown } | null)?.Assets
  if (!Array.isArray(assets)) return null
  let newest: string | null = null
  for (const asset of assets) {
    const version = (asset as { Version?: unknown } | null)?.Version
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]*)?$/.test(version)) continue
    if (newest === null || compareVersions(version, newest) > 0) newest = version
  }
  return newest
}

/* Once per build, as `release()`: the pages and the config's hook each ask. */
let resolved: Promise<ReleaseV2> | undefined
export function releaseV2(): Promise<ReleaseV2> {
  resolved ??= resolveReleaseV2()
  return resolved
}

const KINDS = Object.keys(FILES) as V2File[]

async function resolveReleaseV2(): Promise<ReleaseV2> {
  const everywhere = (url: string) => Object.fromEntries(KINDS.map((k) => [k, url])) as Record<V2File, string>
  const fallback: ReleaseV2 = { version: null, github: everywhere(RELEASES_LIST_V2), bucket: {} }
  const origin = process.env.UPDATES_V2_ORIGIN?.replace(/\/+$/, '')
  if (!origin) return fallback

  try {
    const res = await fetch(`${origin}/win-x64/releases.win-x64-stable.json`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`the win-x64 feed: ${res.status}`)
    const version = newestInFeed(await res.json())
    if (!version) throw new Error('the win-x64 feed lists no version')
    const page = `${GITHUB}/releases/tag/v${version}`
    const tagAnswers = reachable(page)
    const onRelease = async (kind: V2File): Promise<string> => {
      const url = `${GITHUB}/releases/download/v${version}/${FILES[kind].release(version)}`
      if (await reachable(url)) return url
      console.warn(`[site] v2 ${kind}: ${url} does not answer; linking the release's page`)
      return (await tagAnswers) ? page : RELEASES_LIST_V2
    }
    const inBucket = async (kind: V2File): Promise<[V2File, string] | null> => {
      const url = `${origin}/${FILES[kind].bucket}`
      return (await reachable(url)) ? [kind, url] : null
    }
    const [github, bucket] = await Promise.all([
      Promise.all(KINDS.map(async (k) => [k, await onRelease(k)] as const)),
      Promise.all(KINDS.map(inBucket)),
    ])
    return {
      version,
      github: Object.fromEntries(github) as Record<V2File, string>,
      bucket: Object.fromEntries(bucket.filter((x) => x !== null)),
    }
  } catch (error) {
    // A build must not fail because the update host is having a moment.
    console.warn(`[site] v2 downloads fall back to the releases list: ${String(error)}`)
    return fallback
  }
}

/**
 * What the v2 page links to: the stable addresses, as `downloads()` does for
 * version 1 — except under `astro dev`, which serves no `_redirects`.
 */
export async function downloadsV2(): Promise<Record<V2File, string>> {
  const { github, bucket } = await releaseV2()
  if (import.meta.env.DEV) return { ...github, ...bucket }
  return DOWNLOAD_PATHS_V2
}
