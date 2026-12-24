/*
  The catalog's pages as Markdown, each the twin of its page in the same
  language: `/plugins.md`, `/ru/plugins.md`, `/plugins/<id>.md` and so on.
*/
import { fill, linkFor, strings, type Locale } from './i18n/index.ts'
import { COMPLAINTS, KIT, LISTING, LIST_ISSUE, UNOFFICIAL, aboutOf, authorOf, consentOf, contentOf, installLink, listedPlugins, nameOf, type Plugin } from './plugins.ts'

const reply = (blocks: string[]): Response =>
  new Response(`${blocks.join('\n\n').replaceAll(' ', ' ')}\n`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })

const list = (lines: string[]): string => lines.map((l) => `- ${l}`).join('\n')

export async function catalogMarkdown(lang: Locale, site: URL): Promise<Response> {
  const s = strings(lang).plugins
  const at = (path: string) => new URL(linkFor(lang, path), site).href
  const plugins = await listedPlugins()
  const can = list(s.can.items.map((c, i, all) => `**${c.title}${i === all.length - 1 ? ` (${s.can.soon})` : ''}.** ${c.text}`))
  return reply([
    `# ${s.h}`,
    s.lede,
    ...(plugins.length === 0
      ? [`## ${s.empty.title}`, s.empty.text]
      : [
          `## ${s.list.title}`,
          list(plugins.map(({ id, data: p }) => `[${nameOf(p, lang).text}](${at(`/plugins/${id}`)}.md) — ${aboutOf(p, lang).text} ${s.category[p.category]}. ${fill(s.by, { author: authorOf(p) })}.`)),
        ]),
    `## ${s.can.title}`,
    can,
    s.can.not,
    `## ${s.make.title}`,
    s.make.text,
    `[${s.make.kit}](${new URL(KIT, site).href})`,
    `## ${s.get.title}`,
    s.get.steps.map((step, i) => `${i + 1}. **${step.title}.** ${step.text}`).join('\n'),
    list([`[${s.get.form}](${LIST_ISSUE})`, `[${s.get.rules}](${new URL(LISTING, site).href})`]),
    `## ${s.wild.title}`,
    `${s.wild.warn} [${s.wild.button}](${UNOFFICIAL})`,
    `## ${s.complaint.title}`,
    fill(s.complaint.text, { mail: COMPLAINTS }),
  ])
}

/** The twin of `/plugins/<id>/install`. */
export function installMarkdown(plugin: Plugin, lang: Locale, site: URL): Response {
  const s = strings(lang).plugins.one
  const p = plugin.data
  const at = (path: string) => new URL(linkFor(lang, path), site).href
  return reply([
    `# ${fill(s.go.title, { name: nameOf(p, lang).text })}`,
    aboutOf(p, lang).text,
    `${s.go.open}: \`${installLink(p.id)}\`\n\n${s.go.none} ${s.needsLink}: ${at('/v2')}`,
    s.note,
    `[${s.go.page}](${at(`/plugins/${p.id}`)}.md)`,
  ])
}

/** The twin of `/plugins/install`: the page without a repository, whose fragment never reaches the server. */
export function fromMarkdown(lang: Locale, site: URL): Response {
  const s = strings(lang).plugins
  return reply([
    `# ${s.from.title}`,
    s.from.warn,
    s.from.text,
    fill(s.from.none, { example: `\`${new URL('/plugins/install', site).href}#owner/repository\`` }),
    `[${s.from.docs}](${new URL('/plugins/docs/publishing.md', site).href})`,
  ])
}

export function pluginMarkdown(plugin: Plugin, lang: Locale, site: URL): Response {
  const s = strings(lang).plugins
  const p = plugin.data
  const at = (path: string) => new URL(linkFor(lang, path), site).href
  const may = consentOf(p).map((g) => `**${s.group[g.group]}**\n\n${list(g.lines.map((l) => [s.perm[l.id], l.hosts.join(', ')].filter(Boolean).join(': ')))}`)
  return reply([
    `# ${nameOf(p, lang).text}`,
    aboutOf(p, lang).text,
    list([
      s.category[p.category],
      `${s.one.author}: ${authorOf(p)}`,
      `${s.one.version}: ${p.version}`,
      `${s.one.license}: ${p.license}`,
      `${s.one.code}: ${p.repository}`,
      `${s.one.reviewed}: ${p.repository}/tree/${p.commit}`,
      `${s.one.package}: ${p.package}`,
      `${s.one.hash}: ${p.hash}`,
    ]),
    `${s.one.install}: \`${installLink(p.id)}\`\n\n${s.one.needs} ${s.one.needsLink}: ${at('/v2')}`,
    ...(plugin.shots.length > 0
      ? [`## ${s.one.shots.title}`, plugin.shots.map((shot) => `![${(shot.alt[lang] ?? shot.alt.en!).replace(/[\\[\]()<>*_`~!&#|]/g, '\\$&')}](${new URL(`/plugins/screenshots/${p.id}/${shot.name}-${shot.width}.webp`, site).href})`).join('\n\n')]
      : []),
    ...(p.content ? [`## ${s.one.plays}`, contentOf(p, lang).text] : []),
    `## ${s.one.may}`,
    ...(may.length > 0 ? may : [s.one.mayNothing]),
    `${s.one.note} ${s.one.off}`,
    `## ${s.complaint.title}`,
    fill(s.complaint.text, { mail: COMPLAINTS }),
    `[${s.one.back}](${at('/plugins')}.md)`,
  ])
}
