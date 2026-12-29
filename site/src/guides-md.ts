/* `/guides` as Markdown (`/guides.md`, `/ru/guides.md`, `/zh/guides.md`): the same list, each link to a page's own twin. */
import { guidesByTopic, guidesUpdated } from './guides.ts'
import { fill, linkFor, strings, type Locale } from './i18n/index.ts'

export async function guidesMarkdown(lang: Locale, site: URL): Promise<Response> {
  const { guides: s, markdown } = strings(lang)
  const at = (path: string) => new URL(path, site).href
  const topics = await guidesByTopic(lang)
  const body = [
    `# ${s.h}`,
    `> ${s.lede}`,
    [fill(markdown.source, { url: at(linkFor(lang, '/guides')) }), fill(markdown.updated, { date: (await guidesUpdated(lang)).toISOString().slice(0, 10) })].join('\n'),
    ...topics.flatMap(({ topic, pages }) => [
      `## ${s.topics[topic]}`,
      pages.map((p) => `- [${p.data.short}](${at(`/${p.id}.md`)})${p.data.v2 ? ` (${s.v2})` : ''}: ${p.data.description}`).join('\n'),
    ]),
  ].join('\n\n')
  return new Response(`${body}\n`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}
