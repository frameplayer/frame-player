/* The list of this site's agent skills, in the Agent Skills discovery format. See src/agent-skill.ts. */
import { createHash } from 'node:crypto'
import type { APIRoute } from 'astro'
import { SKILL_DESCRIPTION, SKILL_NAME, skillText } from '../../../agent-skill.ts'

export const GET: APIRoute = async ({ site }) => {
  const text = await skillText(site!)
  const body = {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [
      {
        name: SKILL_NAME,
        type: 'skill-md',
        description: SKILL_DESCRIPTION,
        url: new URL(`/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`, site).href,
        digest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
      },
    ],
  }
  return new Response(`${JSON.stringify(body, null, 2)}\n`, { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
}
