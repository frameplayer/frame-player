/*
  What the plugin documentation's text routes answer: a page's Markdown twin, and every page in one file. The
  pure half (which file, where a link leads) is plugin-docs.ts; this is the half that reads the collection.
*/
import { getEntry } from 'astro:content'
import { DOCS, docMarkdown } from './plugin-docs.ts'

async function twinOf(slug: string, site: URL): Promise<string> {
  const page = DOCS.find((d) => d.slug === slug)
  const entry = await getEntry('docs', slug || 'index')
  if (!page || !entry) throw new Error(`plugin docs: no page "${slug}"`)
  return docMarkdown(page, entry.body ?? '', site)
}

export async function twinResponse(slug: string, site: URL): Promise<Response> {
  return new Response(await twinOf(slug, site), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}

/** The llms-full.txt convention: a title and summary, then every page in the sidebar's order. */
export async function fullText(site: URL): Promise<string> {
  const pages = await Promise.all(DOCS.map((d) => twinOf(d.slug, site)))
  return [
    '# Frame Player 2: plugin documentation',
    '',
    '> How to write, run and publish a plugin for Frame Player 2: a few Svelte 5 components and a plugin.json, run in an isolate and drawn by the player with its own components.',
    '',
    `Each page is also at its own address with .md; the index is ${new URL('/llms.txt', site).href}.`,
    '',
    pages.join('\n---\n\n'),
  ].join('\n')
}
