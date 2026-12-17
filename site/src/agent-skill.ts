/*
  The plugin documentation as an agent skill, for an assistant that looks for one at the site's address
  (`/.well-known/agent-skills/index.json`, the Agent Skills discovery format): the kit's own instructions for an
  agent (AGENTS.md), with where everything else is. Built from the same files as the pages, so it says what
  they say.
*/
import { getEntry } from 'astro:content'
import { DOCS, docMarkdown, docTwin } from './plugin-docs.ts'

export const SKILL_NAME = 'frame-player-plugin'
export const SKILL_DESCRIPTION =
  'Write, check and publish a plugin for Frame Player 2 (Svelte 5 components and a plugin.json, built with the fp-plugin kit): where the documentation is, and what an agent may do on the author’s behalf.'

export async function skillText(site: URL): Promise<string> {
  const agents = DOCS.find((d) => d.slug === 'agents')!
  const entry = await getEntry('docs', 'agents')
  const body = docMarkdown(agents, entry?.body ?? '', site)
  const at = (path: string) => new URL(path, site).href
  return [
    '---',
    `name: ${SKILL_NAME}`,
    // Quoted: the description has a colon, which plain YAML would read as the start of a mapping.
    `description: ${JSON.stringify(SKILL_DESCRIPTION)}`,
    '---',
    '',
    body.trim(),
    '',
    '## The documentation',
    '',
    `Read the page a task needs before writing code; all of them in one file: ${at('/plugins/docs/llms-full.txt')}.`,
    '',
    ...DOCS.filter((d) => d.slug !== 'agents').map((d) => `- [${d.short}](${at(docTwin(d.slug))}): ${d.description}`),
    '',
  ].join('\n')
}
