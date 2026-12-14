/*
  The home page as Markdown: its language's llms.txt under the address every
  page's twin has (`/ru.md` beside `/ru`), so one
  rule finds them all. The other languages are `[lang].md.ts`.
*/
import type { APIRoute } from 'astro'
import { llmsText } from '../llms.ts'

export const GET: APIRoute = async ({ site }) =>
  new Response(await llmsText('en', site!), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
