/*
  The documentation for plugin authors, at /plugins/docs.

  The pages are the kit's own Markdown files (`src-skathi/plugin-kit/docs/*.md`, `REFERENCE.md`, `AGENTS.md`) and
  the catalog's policy (`plugins/README.md`), read where they are as `changelog/` is: one text, which GitHub shows
  in the repository, the package carries beside the code and this site renders. Nothing here is a second copy.

  This module is pure — no Astro — because the rehype plugin in astro.config.ts imports it as well as the pages.
  It says which file is which page, and where a link written inside one of them leads once it is read away
  from the repository: to another page here, or to the file on GitHub.

  The documentation is in English only, as the kit is. Its page chrome is therefore in this file rather than in
  the site's dictionaries, which hold every string in three languages.
*/

export const REPO = 'https://github.com/frameplayer/frame-player'
/** The branch the kit lives on. */
export const BRANCH = 'main'

export type DocGroup = 'start' | 'build' | 'ship' | 'agents' | 'kit'

export interface DocPage {
  /** The address under /plugins/docs; '' is /plugins/docs itself. */
  slug: string
  /** Repository-relative, with forward slashes. */
  file: string
  group: DocGroup
  /** What the page is called in the sidebar, a "Next" card and llms.txt. */
  short: string
  /** The meta description and the line in llms.txt. At most 170 characters. */
  description: string
}

export const GROUPS: Record<DocGroup, string> = {
  start: 'Start',
  build: 'Building',
  ship: 'Shipping',
  agents: 'Agents',
  kit: 'The kit',
}

/** The order here is the order of the sidebar and of "Previous" and "Next". */
export const DOCS: readonly DocPage[] = [
  {
    slug: '',
    file: 'src-skathi/plugin-kit/docs/getting-started.md',
    group: 'start',
    short: 'Getting started',
    description: 'A plugin for Frame Player 2 is a few Svelte components and a manifest. Set up the kit, write a first section and run it in the player.',
  },
  {
    slug: 'manifest',
    file: 'src-skathi/plugin-kit/docs/manifest.md',
    group: 'start',
    short: 'The manifest',
    description: 'Every field of plugin.json, the permissions a plugin asks for, the words in locales/ and where the code goes.',
  },
  {
    slug: 'tags',
    file: 'src-skathi/plugin-kit/REFERENCE.md',
    group: 'build',
    short: 'The tags',
    description: 'Every fp- tag a plugin draws its interface with: props, events, icons and tones, and the limits of one surface.',
  },
  {
    slug: 'api',
    file: 'src-skathi/plugin-kit/docs/api.md',
    group: 'build',
    short: 'The API',
    description: 'Everything @frameplayer/plugin gives: definePlugin, films and playback, storage, secrets, the viewer and the player.',
  },
  {
    slug: 'player',
    file: 'src-skathi/plugin-kit/docs/player.md',
    group: 'build',
    short: 'What the player does',
    description: 'What a plugin can count on and is held to: the network, servers at home, certificates, pictures, films and limits.',
  },
  {
    slug: 'svelte',
    file: 'src-skathi/plugin-kit/docs/svelte.md',
    group: 'build',
    short: 'What of Svelte works',
    description: 'Which Svelte 5 features work in a plugin, which the build refuses and what to write instead.',
  },
  {
    slug: 'testing',
    file: 'src-skathi/plugin-kit/docs/testing.md',
    group: 'build',
    short: 'Testing',
    description: 'Run a plugin in bun test without the player: draw its sections, press its buttons, answer its requests and read the films it opens.',
  },
  {
    slug: 'command',
    file: 'src-skathi/plugin-kit/docs/command.md',
    group: 'ship',
    short: 'The command',
    description: 'fp-plugin create, dev, build, check, validate, pack, trace and catalog: making and building a plugin, packing the file a viewer installs, reading an error, filling a catalog entry.',
  },
  {
    slug: 'publishing',
    file: 'src-skathi/plugin-kit/docs/publishing.md',
    group: 'ship',
    short: 'Publishing',
    description: 'A release, its hash, the three ways a viewer installs a plugin, and how a plugin and its updates get into the catalog.',
  },
  {
    slug: 'catalog',
    file: 'plugins/README.md',
    group: 'ship',
    short: 'The catalog policy',
    description: 'What the plugin catalog lists, the steps to get listed, what the check and a reviewer read, updates and takedowns.',
  },
  {
    slug: 'agents',
    file: 'src-skathi/plugin-kit/AGENTS.md',
    group: 'agents',
    short: 'For an agent',
    description: 'What an AI agent helping with a Frame Player plugin may do on the author’s behalf, and what stays the author’s.',
  },
  {
    slug: 'contributing',
    file: 'src-skathi/plugin-kit/docs/contributing.md',
    group: 'kit',
    short: 'Working on the kit',
    description: 'For a change to the plugin kit itself: setting it up from the repository, its two test plugins, what is generated and how to send the change.',
  },
]

/** The chrome of the pages, in English as the pages are. */
export const UI = {
  section: 'Plugin docs',
  search: 'Search the docs',
  searchKey: '/',
  noResults: 'Nothing found',
  onThisPage: 'On this page',
  menu: 'Menu',
  close: 'Close the menu',
  previous: 'Previous',
  next: 'Next',
  copyPage: 'Copy page',
  copied: 'Copied',
  copyCode: 'Copy',
  more: 'More ways to read this page',
  viewMarkdown: 'View as Markdown',
  askDocs: 'Ask the docs',
  askNote: 'AI answers from these pages. What you type goes to Tolkly.',
  askClaude: 'Ask Claude about this page',
  askChatGPT: 'Ask ChatGPT about this page',
  askClaudeShort: 'Ask Claude',
  askChatGPTShort: 'Ask ChatGPT',
  allInOne: 'All pages in one file',
  edit: 'Source on GitHub',
  english: 'The plugin documentation is in English.',
  /** What an assistant is asked when the reader opens the page in one. */
  ask: (url: string) => `Read ${url} and help me write a Frame Player 2 plugin with it.`,
} as const

export const docPath = (slug: string): string => (slug ? `/plugins/docs/${slug}` : '/plugins/docs')
export const docTwin = (slug: string): string => `${docPath(slug)}.md`
export const githubOf = (file: string): string => `${REPO}/blob/${BRANCH}/${file}`

const BY_FILE = new Map(DOCS.map((d) => [d.file, d]))

/** The page a repository path is, if it is one. */
export const pageOfFile = (file: string): DocPage | undefined => BY_FILE.get(file)

/** Repository-relative path of a file on disk, when it is one of the pages. */
export function pageOfDisk(path: string): DocPage | undefined {
  const posix = path.replaceAll('\\', '/')
  return DOCS.find((d) => posix.endsWith(`/${d.file}`))
}

/**
 * Where a link written in `from` (a page's file) leads on the site: another page (its address, or its Markdown
 * twin with `twin`), or wherever it leads on GitHub — resolved from the file's own address there, so a link that
 * climbs out of the repository's files (`../../issues/new`, as GitHub lets one) still leads where it led.
 * Absolute links and fragments of the same page are left as they are.
 */
export function docLink(from: string, href: string, { twin = false, site }: { twin?: boolean; site?: URL } = {}): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return href
  const resolved = new URL(href, githubOf(from))
  const files = new URL(githubOf('')).pathname
  const page = resolved.pathname.startsWith(files) ? pageOfFile(decodeURIComponent(resolved.pathname.slice(files.length))) : undefined
  if (!page) return resolved.href
  const local = twin ? docTwin(page.slug) : docPath(page.slug)
  return `${site ? new URL(local, site).href : local}${resolved.hash}`
}

/** The first `# heading` of a page's Markdown: its title. */
export function titleOf(markdown: string): string {
  const m = /^#\s+(.+)$/m.exec(markdown)
  if (!m) throw new Error('a documentation page without a # title')
  return m[1]!.replace(/`/g, '').trim()
}

/**
 * A page as Markdown for something that reads rather than renders: its own text, every relative link made
 * absolute (another page's twin, or the file on GitHub), and where it is on the site.
 */
export function docMarkdown(page: DocPage, body: string, site: URL): string {
  const text = body
    .replaceAll('\r\n', '\n')
    .replace(/<!--[\s\S]*?-->\n*/g, '')
    .replace(/\]\(([^)\s]+)\)/g, (_, href: string) => `](${docLink(page.file, href, { twin: true, site })})`)
    .trim()
  const [title, ...rest] = text.split('\n')
  return [title, '', `> ${page.description}`, '', `Source: ${new URL(docPath(page.slug), site).href}`, ...rest, ''].join('\n')
}

/** `previous` and `next` in the sidebar's order. */
export function neighbours(slug: string): { previous?: DocPage; next?: DocPage } {
  const i = DOCS.findIndex((d) => d.slug === slug)
  return { previous: DOCS[i - 1], next: DOCS[i + 1] }
}
