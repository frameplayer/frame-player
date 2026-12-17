/*
  `/plugins` as Markdown, its twin like every page's: the listed plugins with what each reaches and may
  do, and where the policy is. English only, as the entries are.
*/
import type { APIRoute } from 'astro'
import { en } from '../i18n/en.ts'
import { COMPLAINTS, KIT, LISTING, installLink, listedPlugins } from '../plugins.ts'

export const GET: APIRoute = async ({ site }) => {
  const s = en.plugins
  const plugins = await listedPlugins()
  const plain = (t: string) => t.replaceAll('**', '')
  const body = [
    `# ${s.h}`,
    '',
    `> ${s.lede}`,
    '',
    `Source: ${new URL('/plugins', site).href}`,
    '',
    plain(s.v2),
    '',
    ...(plugins.length === 0
      ? [`## ${s.emptyH}`, '', s.empty, '']
      : plugins.flatMap(({ data: p }) => [
          `## ${p.name}`,
          '',
          p.summary,
          '',
          `- ${s.category[p.category]} · ${s.version} ${p.version} · ${s.licence} ${p.license}`,
          `- ${s.contentH}: ${p.content}`,
          `- ${s.hostsH}: ${[p.hosts.join(', '), p.userHosts ? s.userHosts : ''].filter(Boolean).join('. ') || s.hostsNone}`,
          `- ${s.permsH}: ${p.permissions.length ? p.permissions.map((n) => s.perm[n]).join('; ') : s.permsNone}`,
          `- ${s.install}: ${installLink(p.id)}`,
          `- ${s.package}: ${p.package} (${p.hash})`,
          `- ${s.source}: ${p.repository} (${s.reviewed} ${p.commit})`,
          '',
        ])),
    `## ${s.whatH}`,
    '',
    ...s.what.map((l) => `- ${plain(l)}`),
    '',
    s.notWhat,
    '',
    `## ${s.makeH}`,
    '',
    `${s.make} ${new URL(`${KIT}.md`, site).href}`,
    '',
    `## ${s.listH}`,
    '',
    `${s.list} ${new URL(`${LISTING}.md`, site).href}`,
    '',
    `## ${s.complaintH}`,
    '',
    s.complaint.replace('{mail}', COMPLAINTS),
    '',
  ].join('\n')
  return new Response(body, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}
