/* What `/guides` lists, for the page, its Markdown twin and the sitemap. */
import type { Locale } from './i18n/index.ts'
import { englishPages, pageIn, type PageEntry } from './i18n/pages.ts'
import { TOPICS, type Topic } from './topics.ts'

/** Every page by topic, each in `lang` where it is translated. A page without a topic fails the build. */
export async function guidesByTopic(lang: Locale): Promise<{ topic: Topic; pages: PageEntry[] }[]> {
  const english = await englishPages()
  const lone = english.filter((p) => !p.data.topic).map((p) => p.id)
  if (lone.length > 0) throw new Error(`no \`topic\` in the frontmatter, so /guides cannot list: ${lone.join(', ')}`)
  return Promise.all(
    TOPICS.map(async (topic) => ({
      topic,
      pages: await Promise.all(english.filter((p) => p.data.topic === topic).map(async (p) => (await pageIn(lang, p.id))!)),
    })),
  )
}

/** The day the list last changed, as far as its pages say: the newest `updated` among them. */
export async function guidesUpdated(lang: Locale): Promise<Date> {
  const pages = (await guidesByTopic(lang)).flatMap((g) => g.pages)
  return new Date(Math.max(...pages.map((p) => p.data.updated.getTime())))
}
