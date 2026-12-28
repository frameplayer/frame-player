/*
  Version 2's page as Markdown (`/v2.md`, `/ru/v2.md`, `/zh/v2.md`): the same
  dictionary the page is drawn from, without the mocks and the measurements'
  charts. The page's `V2_UPDATED` goes into the sitemap as well.
*/
import { fill, linkFor, strings, type Locale } from './i18n/index.ts'
import { DOWNLOAD_PATHS_V2, releaseV2 } from './release-v2.ts'

/** The day the page's words were last revised; change it with them. */
export const V2_UPDATED = new Date('2026-12-29')

const list = (lines: string[]): string => lines.map((l) => `- ${l}`).join('\n')

export async function v2Markdown(lang: Locale, site: URL): Promise<Response> {
  const all = strings(lang)
  const s = all.v2
  const at = (path: string) => new URL(path, site).href
  const { version } = await releaseV2()
  const said = s.hero.headline.split('|').map((line) => line.split(' ').join(s.hero.headlineGap)).join(s.hero.headlineGap)
  const menu = s.mock.settings
  const names = { settings: menu.title, appearance: menu.appearance, live: menu.live, putBack: s.mock.float.putBack, floating: s.mock.float.floating, barWidth: s.mock.float.barWidth }
  const part = (p: { title: string; lede: string }, ...more: string[]) => [`## ${p.title}`, p.lede, ...more]
  const cards = (items: { title: string; text: string; where?: string }[]) =>
    list(items.map((c) => `**${c.title}${/[.!?。]$/.test(c.title) ? '' : lang === 'zh' ? '。' : '.'}** ${c.text}${c.where ? ` (${c.where})` : ''}`))

  const blocks = [
    `# ${s.meta.title}${version ? ` (${version})` : ''}`,
    `> ${said}`,
    s.meta.description,
    [fill(all.markdown.source, { url: at(linkFor(lang, '/v2')) }), fill(all.markdown.updated, { date: V2_UPDATED.toISOString().slice(0, 10) })].join('\n'),
    s.hero.lede,
    list([
      `[${s.download.windows}](${at(DOWNLOAD_PATHS_V2.windows)})`,
      `[${s.download.portable}](${at(DOWNLOAD_PATHS_V2.portable)})`,
      `[${s.download.macos}](${at(DOWNLOAD_PATHS_V2.macos)})`,
    ]),
    ...part(
      s.bench,
      list([s.bench.bigWindows, s.bench.bigMacos].map((b, i) => `${i === 0 ? s.bench.windows : s.bench.macos}: ${b.n}${b.unit} ${b.text}`)),
      s.bench.noteWindows,
      s.bench.noteMacos,
      fill(s.bench.note, { system: '' }).trim(),
    ),
    ...part(s.skip, list(s.skip.points), s.skip.cap),
    ...part(s.escape),
    ...part(s.mini, cards(s.mini.steps)),
    ...part(s.float, list(s.float.points.map((p) => fill(p, names))), fill(s.float.cap, names)),
    ...part(s.upscale, list(s.upscale.points)),
    ...part(s.look, list(s.look.points.map((p) => fill(p, names)))),
    ...part(s.glass, list(s.glass.points)),
    ...part(s.hdr),
    ...part(s.motion, cards(s.motion.cards)),
    ...part(s.plugins, cards([s.plugins.source, s.plugins.lists, s.plugins.ask, s.plugins.kit]), `[${s.plugins.catalog.open}](${at(linkFor(lang, '/plugins'))}.md)`),
    ...part(s.grid, cards(s.grid.cells)),
    ...part(s.beside, list(s.beside.checks)),
  ]
  return new Response(`${blocks.join('\n\n').replaceAll('\u00a0', ' ')}\n`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}
