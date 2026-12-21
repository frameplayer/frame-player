import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'astro/zod'
import sharp from 'sharp'
import { DEFAULT_LOCALE, LOCALE_META, type Locale } from './i18n/locales.ts'
import { GITHUB } from './components/v2/links.ts'
import { isReserved } from '../../plugins/tools/index-file.mjs'

/*
  The plugin catalog, from `plugins/<id>.json` at the root of the repository: one reviewed release
  each (plugins/README.md). The pages (views/Plugins.astro, views/Plugin.astro), their Markdown twins
  (plugins-md.ts) and the signed index (pages/plugins/index.json.ts) read the entries through here; the
  player's side of the index is src-skathi/src/plugins/index.rs.

  Read from disk rather than as a content collection: the catalog starts empty, and an empty
  collection is a warning on every build. The catalog's own workflow holds every file to its JSON
  Schema and to its package; this refuses only a file the pages could not draw. Resolved against the
  working directory, as release.ts explains: Astro builds with the site as the cwd.
*/

/** A string of `min`–`max` characters, counted as the catalog's check counts them: by code point, not UTF-16 unit. */
const chars = (min: number, max: number) =>
  z.string().refine((v) => [...v].length >= min && [...v].length <= max, { message: `${min}–${max} characters` })

/** What a listed plugin may be, in the order the empty shelves stand in. */
export const CATEGORIES = ['own-server', 'official-api', 'public-domain', 'open-licence', 'tool'] as const

/** One line that says what a picture shows, as the catalog's schema has it. */
const CAPTION = chars(1, 160).refine((v) => /^(?!\s)[^\p{Cc}\p{Zl}\p{Zp}]+$/u.test(v), { message: 'one line of text' })

const ENTRY = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/),
    name: chars(1, 60),
    summary: chars(0, 160),
    category: z.enum(CATEGORIES),
    content: chars(0, 400),
    contents: z.record(z.string(), chars(1, 400)).optional(),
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
    mediaHosts: z.array(z.string()).optional(),
    userHosts: z.boolean(),
    names: z.record(z.string(), z.string()).optional(),
    description: z.record(z.string(), z.string()).optional(),
    author: z.string().optional(),
    glyph: z.string().regex(/^M[A-Za-z0-9 ,.+-]*$/).max(2048).optional(),
    icon: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
    accent: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
    screenshots: z.array(z.object({ file: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}\.(webp|jpg|png)$/), alt: z.object({ en: CAPTION }).catchall(CAPTION) })).max(5).optional(),
    permissions: z.array(z.enum(['net', 'storage', 'storage.synced', 'secrets', 'player.open', 'playback', 'catalog.open', 'toast', 'image', 'browser'])),
  })
  .loose()

type Entry = z.infer<typeof ENTRY>

export interface Plugin {
  id: string
  data: Entry
  /** Its coloured icon, a PNG, for an entry that names one. */
  icon: Uint8Array<ArrayBuffer> | undefined
  /** Pictures of it at work, in the entry's order. */
  shots: Shot[]
}

export interface Shot {
  /** The file's name without its ending. */
  name: string
  /** What it shows, by language; English always. */
  alt: Record<string, string>
  bytes: Uint8Array<ArrayBuffer>
  /** Of the largest copy. */
  width: number
  height: number
  /** The copies the site makes (pages/plugins/screenshots), narrowest first. */
  widths: number[]
}

/** The widths a screenshot is served at: in the strip on either kind of screen, and large. */
const SHOT_WIDTHS = [640, 1120, 2000]

let cached: Promise<Plugin[]> | undefined

/** Every listed plugin, by name. */
export function listedPlugins(): Promise<Plugin[]> {
  cached ??= read()
  return cached
}

async function read(): Promise<Plugin[]> {
  const dir = resolve(process.cwd(), '..', 'plugins')
  /* No folder is a catalog nobody is in yet; any other failure is one. */
  const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const files = names.filter((f) => f.endsWith('.json')).sort()
  const all = await Promise.all(
    files.map(async (file) => {
      const id = file.slice(0, -'.json'.length)
      // A link's target can change in a commit the catalog's check does not look at: only the file itself is reviewed.
      if (!(await lstat(resolve(dir, file))).isFile()) throw new Error(`plugins/${file} is not a regular file`)
      if (isReserved(id)) throw new Error(`plugins/${file}: ${id} is a name the site publishes in /plugins/ itself`)
      const parsed = ENTRY.safeParse(JSON.parse(await readFile(resolve(dir, file), 'utf8')))
      if (!parsed.success) throw new Error(`plugins/${file}: ${parsed.error.message}`)
      if (parsed.data.id !== id) throw new Error(`plugins/${file} says its id is ${parsed.data.id}`)
      return { id, data: parsed.data, icon: parsed.data.icon ? await iconFile(dir, id, parsed.data.icon) : undefined, shots: await shotsOf(dir, id, parsed.data.screenshots ?? []) }
    }),
  )
  return all.sort((a, b) => a.data.name.localeCompare(b.data.name, 'en'))
}

/** The picture beside the entry, which is what the entry says or nothing: the index signs that hash. */
async function iconFile(dir: string, id: string, hash: string): Promise<Uint8Array<ArrayBuffer>> {
  const file = resolve(dir, 'icons', `${id}.png`)
  if (!(await lstat(file)).isFile()) throw new Error(`plugins/icons/${id}.png is not a regular file`)
  const bytes = new Uint8Array(await readFile(file))
  if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== hash) throw new Error(`plugins/icons/${id}.png is not the icon plugins/${id}.json names`)
  return bytes
}

/** The pictures beside the entry. The catalog's check holds them to a kind and a size; this reads what it names. */
async function shotsOf(dir: string, id: string, named: NonNullable<Entry['screenshots']>): Promise<Shot[]> {
  return Promise.all(
    named.map(async ({ file, alt }) => {
      const at = resolve(dir, 'screenshots', id, file)
      if (!(await lstat(at)).isFile()) throw new Error(`plugins/screenshots/${id}/${file} is not a regular file`)
      const bytes = new Uint8Array(await readFile(at))
      // As the file holds it, like the check: a photograph's note that it is to be turned is not followed.
      const { width, height } = await sharp(bytes).metadata()
      const most = Math.min(width, SHOT_WIDTHS.at(-1)!)
      return { name: file.slice(0, file.lastIndexOf('.')), alt, bytes, width: most, height: Math.round((height * most) / width), widths: [...SHOT_WIDTHS.filter((w) => w < most), most] }
    }),
  )
}

/** Where the site publishes a plugin's icon, or undefined for one that has none. */
export const iconPath = (p: Entry): string | undefined => (p.icon ? `/plugins/icons/${p.id}.png` : undefined)

/** A text of the plugin's own, and the language it turned out to be in where that is not the page's. */
export interface Said {
  text: string
  lang?: 'en'
}

const said = (lang: Locale, words: Record<string, string> | undefined, english: string): Said => {
  // The page's own full tag too: `zh-Hans` is what the Chinese pages are in.
  const own = words?.[lang] ?? words?.[LOCALE_META[lang].htmlLang]
  if (own) return { text: own }
  return { text: words?.[DEFAULT_LOCALE] || english, lang: lang === DEFAULT_LOCALE ? undefined : 'en' }
}

export const nameOf = (p: Entry, lang: Locale): Said => said(lang, p.names, p.name)
/** What it does, in a line or two: its package's words in the reader's language, the entry's summary otherwise. */
export const aboutOf = (p: Entry, lang: Locale): Said => said(lang, p.description, p.summary)
/** What it shows and why the viewer may watch it: in the reader's language where the entry has it. */
export const contentOf = (p: Entry, lang: Locale): Said => said(lang, p.contents, p.content)
/** Who wrote it: as its package says, the repository's owner when it does not. */
export const authorOf = (p: Entry): string => p.author ?? new URL(p.repository).pathname.split('/')[1]!

export type Group = 'network' | 'data' | 'player'
export type LineId =
  | 'hosts' | 'hostsWide' | 'userHosts' | 'media' | 'mediaWide' | 'secrets' | 'playback' | 'storage' | 'synced'
  | 'open' | 'catalog' | 'browser' | 'toast' | 'image'

export interface Line {
  id: LineId
  /** What could be used against the viewer carries a mark, as on the player's consent sheet. */
  mark: boolean
  hosts: string[]
}

const GROUPS: [Group, LineId[]][] = [
  ['network', ['hostsWide', 'mediaWide', 'userHosts', 'hosts', 'media']],
  ['data', ['secrets', 'playback', 'storage', 'synced']],
  ['player', ['open', 'catalog', 'browser', 'toast', 'image']],
]
const PERMISSION: Partial<Record<LineId, Entry['permissions'][number]>> = {
  secrets: 'secrets', playback: 'playback', storage: 'storage', synced: 'storage.synced',
  open: 'player.open', catalog: 'catalog.open', browser: 'browser', toast: 'toast', image: 'image',
}

/** What a plugin may do, as the player's consent sheet groups and orders it (plugins/permissions.ts of version 2). */
export function consentOf(p: Entry): { group: Group; lines: Line[] }[] {
  const wide = p.hosts.filter((h) => h.startsWith('*.'))
  const single = p.hosts.filter((h) => !h.startsWith('*.'))
  const mediaWide = (p.mediaHosts ?? []).filter((h) => h.startsWith('*.'))
  const media = (p.mediaHosts ?? []).filter((h) => !h.startsWith('*.'))
  const line = (id: LineId): Line | undefined => {
    if (id === 'hostsWide') return wide.length > 0 ? { id, mark: true, hosts: wide } : undefined
    if (id === 'hosts') return single.length > 0 ? { id, mark: single.length > 12, hosts: single } : undefined
    if (id === 'mediaWide') return mediaWide.length > 0 ? { id, mark: true, hosts: mediaWide } : undefined
    if (id === 'media') return media.length > 0 ? { id, mark: media.length > 12, hosts: media } : undefined
    if (id === 'userHosts') return p.userHosts ? { id, mark: true, hosts: [] } : undefined
    return p.permissions.includes(PERMISSION[id]!) ? { id, mark: id === 'secrets' || id === 'playback', hosts: [] } : undefined
  }
  return GROUPS.map(([group, ids]) => ({ group, lines: ids.map(line).filter((l) => l !== undefined) })).filter((g) => g.lines.length > 0)
}

/** The link the button opens: the player fetches nothing until the viewer agrees, then only this id's
    package from the signed index. */
export const installLink = (id: string): string => `frameplayer2://plugin/install?catalog=${id}`

/** The documentation for authors, on this site (src/plugin-docs.ts). */
export const KIT = '/plugins/docs'
/** The catalog's policy (plugins/README.md), as a page of that documentation. */
export const LISTING = '/plugins/docs/catalog'
export const LIST_ISSUE = `${GITHUB}/issues/new?template=list-a-plugin.yml`
/** Not the project's list: plugins whose authors put this topic on their repository. */
export const UNOFFICIAL = 'https://github.com/topics/frameplayer2-plugin'
export const COMPLAINTS = 'plugins@frameplayer.app'
