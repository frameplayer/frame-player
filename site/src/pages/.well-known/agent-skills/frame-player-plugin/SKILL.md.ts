/* The plugin skill itself. See src/agent-skill.ts. */
import type { APIRoute } from 'astro'
import { skillText } from '../../../../agent-skill.ts'

export const GET: APIRoute = async ({ site }) =>
  new Response(await skillText(site!), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
