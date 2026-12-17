/* `/ru.md` and `/zh.md`: the other languages' home pages — see index.md.ts. */
import type { APIRoute } from 'astro'
import { llmsText } from '../llms.ts'
import { DEFAULT_LOCALE, enabledLocales, type Locale } from '../i18n/index.ts'

export function getStaticPaths() {
  return enabledLocales()
    .filter((lang) => lang !== DEFAULT_LOCALE)
    .map((lang) => ({ params: { lang } }))
}

export const GET: APIRoute = async ({ params, site }) =>
  new Response(await llmsText(params.lang as Locale, site!), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
