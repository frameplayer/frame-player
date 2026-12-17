import { lstat, readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'astro/zod'
import { RESERVED_IDS } from '../../plugins/tools/index-file.mjs'

/*
  The plugin catalog, from `plugins/<id>.json` at the root of the repository: one reviewed release
  each (plugins/README.md). The pages (views/Plugins.astro, views/Plugin.astro) and the index
  (pages/plugins/index.json.ts) read the entries through here; the player's side of the index is
  src-skathi/src/plugins/index.rs.

  Read from disk rather than as a content collection: the catalog starts empty, and an empty
  collection is a warning on every build. The catalog's own workflow holds every file to the JSON
  Schema beside them and to its package; this refuses only a file the pages could not draw. Resolved
  against the working directory, as release.ts explains: Astro builds with the site as the cwd.
*/

/** A string of `min`–`max` characters, counted as the catalog's check counts them: by code point, not UTF-16 unit. */
const chars = (min: number, max: number) =>
  z.string().refine((v) => [...v].length >= min && [...v].length <= max, { message: `${min}–${max} characters` })

const ENTRY = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/),
    name: chars(1, 60),
    summary: chars(0, 160),
    category: z.enum(['own-server', 'official-api', 'public-domain', 'open-licence', 'tool']),
    content: chars(0, 400),
    repository: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/),
    license: z.string(),
    maintainers: z.array(z.string()).min(1),
    version: z.string(),
    api: z.number().int(),
    tag: z.string(),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    package: z.string().regex(/^https:\/\/github\.com\/[^?#\s]+\.fpplugin$/),
    size: z.number().int().positive(),
    hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    hosts: z.array(z.string()),
    userHosts: z.boolean(),
    names: z.record(z.string()).optional(),
    description: z.record(z.string()).optional(),
    author: z.string().optional(),
    glyph: z.string().optional(),
    permissions: z.array(z.enum(['net', 'storage', 'storage.synced', 'secrets', 'player.open', 'playback', 'catalog.open', 'toast', 'image', 'browser'])),
  })
  .passthrough()

export interface Plugin {
  id: string
  data: z.infer<typeof ENTRY>
}

let cached: Promise<Plugin[]> | undefined

/** Every listed plugin, by name. */
export function listedPlugins(): Promise<Plugin[]> {
  cached ??= read()
  return cached
}

async function read(): Promise<Plugin[]> {
  const dir = resolve(process.cwd(), '..', 'plugins')
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort()
  const all = await Promise.all(
    files.map(async (file) => {
      const id = file.slice(0, -'.json'.length)
      // A link's target can change in a commit the catalog's check does not look at: only the file itself is reviewed.
      if (!(await lstat(resolve(dir, file))).isFile()) throw new Error(`plugins/${file} is not a regular file`)
      if (RESERVED_IDS.includes(id)) throw new Error(`plugins/${file}: ${id} is a name the site publishes in /plugins/ itself`)
      const parsed = ENTRY.safeParse(JSON.parse(await readFile(resolve(dir, file), 'utf8')))
      if (!parsed.success) throw new Error(`plugins/${file}: ${parsed.error.message}`)
      if (parsed.data.id !== id) throw new Error(`plugins/${file} says its id is ${parsed.data.id}`)
      return { id, data: parsed.data }
    }),
  )
  return all.sort((a, b) => a.data.name.localeCompare(b.data.name, 'en'))
}

/** The link the button opens: the player fetches nothing until the viewer agrees, then only this id's
    package from the signed index. */
export const installLink = (id: string): string => `frameplayer2://plugin/install?catalog=${id}`

const REPO = 'https://github.com/frameplayer/frame-player'
/** Frame Player 2 is published as pre-releases of this repository. */
export const V2_DOWNLOADS = `${REPO}/releases`
/** The documentation for authors, on this site (src/plugin-docs.ts). */
export const KIT = '/plugins/docs'
/** The catalog's policy (plugins/README.md), as a page of that documentation. */
export const LISTING = '/plugins/docs/catalog'
export const LIST_ISSUE = `${REPO}/issues/new?template=list-a-plugin.yml`
export const COMPLAINTS = 'plugins@frameplayer.app'

/** A permission's name in the index, as the dictionary's key. */
export const PERMISSIONS = ['net', 'storage', 'storage.synced', 'secrets', 'player.open', 'playback', 'catalog.open', 'toast', 'image', 'browser'] as const
