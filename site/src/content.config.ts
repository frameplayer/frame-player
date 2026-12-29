import { defineCollection } from 'astro:content'
import { z } from 'astro/zod'
import { glob } from 'astro/loaders'
import { DOCS } from './plugin-docs.ts'
import { TOPICS } from './topics.ts'

/*
  The pages beyond the landing page: guides, comparisons, a page per feature.
  One collection, because they share one layout and one set of fields; the
  folder a file sits in is its address — `compare/iina.mdx` is `/compare/iina`,
  and its Russian translation, `ru/compare/iina.mdx`, is `/ru/compare/iina`
  (src/i18n/pages.ts).

  They are reference pages rather than posts. `updated` is the date the page was
  last checked against the player, not the day it was first published, and it
  is what the sitemap reports.
*/
const pages = defineCollection({
  loader: glob({ pattern: '**/*.mdx', base: './src/content/pages' }),
  schema: z.object({
    /*
      Both are capped rather than merely described: a title past ~70 characters
      and a description past ~170 are cut off in a search result, in a link
      preview and in whatever an agent quotes, and the cut lands wherever it
      lands. The build fails instead.
    */
    /** The document title — what a search result shows. */
    title: z.string().max(70),
    /** The meta description, and the link card's text. */
    description: z.string().max(170),
    /** The page's own headline, which can be longer than the title. */
    heading: z.string(),
    lede: z.string(),
    /** The kicker on the page's link card (`bun run og`). Not printed on the
        page itself, where the breadcrumbs already say the same thing. */
    eyebrow: z.string(),
    /** What the page is called wherever it is a link: `/guides`, "Read next". */
    short: z.string(),
    /** When the page first went up. Optional: a page that has never been
        revised is published and updated on the same day. */
    published: z.coerce.date().optional(),
    updated: z.coerce.date(),
    /** A translation only (`ru/…`, `zh/…`): the English page's `updated` date
        it was made from. The build says when the English page has moved on. */
    translated: z.coerce.date().optional(),
    /** Order in lists of pages. */
    order: z.number().default(100),
    /** The group on `/guides` (views/Guides.astro). The English page says it for its translations. */
    topic: z.enum(TOPICS).optional(),
    /** The page is about version 2: its downloads are the beta's, and `/guides` marks it. */
    v2: z.boolean().default(false),
    /** Other pages worth reading after this one, by their id (`compare/iina`). */
    related: z.array(z.string()).default([]),
    faq: z.array(z.object({ q: z.string(), a: z.string() })).default([]),
  }),
})

/*
  Every release of the player, from `changelog/<version>.md` at the root of the
  repository — the files `bun run set-version` writes out of the changesets,
  and the same ones the GitHub release is given as its notes (see
  scripts/changelog.mjs). They live outside the site because the player's
  release is what writes them; the site only reads.

  The id is the version itself: the default would slugify `1.18.0` into
  `1180`, which is a different version.
*/
const releases = defineCollection({
  loader: glob({
    pattern: '*.md',
    base: '../changelog',
    generateId: ({ entry }) => entry.replace(/\.md$/, ''),
  }),
  schema: z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    date: z.coerce.date(),
    /** The sentence a card on the home page prints. */
    summary: z.string().max(200),
  }),
})

/*
  The plugin documentation: the kit's own Markdown files and the catalog's policy, read where they live in the
  repository (src/plugin-docs.ts says which file is which page). The id is the page's slug, `index` for the
  first; the fields a page needs besides its text are in DOCS, so the files carry no frontmatter and read on
  GitHub as they always did.
*/
const docs = defineCollection({
  loader: glob({
    pattern: DOCS.map((d) => d.file),
    base: '..',
    generateId: ({ entry }) => {
      const page = DOCS.find((d) => d.file === entry.replaceAll('\\', '/'))
      if (!page) throw new Error(`plugin docs: ${entry} is not in DOCS`)
      return page.slug || 'index'
    },
  }),
})

export const collections = { pages, releases, docs }
