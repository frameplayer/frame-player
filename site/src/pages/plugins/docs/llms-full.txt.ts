/* The whole plugin documentation in one file, for an agent that reads it at once. See src/plugin-docs.ts. */
import type { APIRoute } from 'astro'
import { fullText } from '../../../plugin-docs-routes.ts'

export const GET: APIRoute = async ({ site }) =>
  new Response(await fullText(site!), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
