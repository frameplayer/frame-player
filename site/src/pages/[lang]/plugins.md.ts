import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE, enabledLocales, type Locale } from '../../i18n/index.ts'
import { catalogMarkdown } from '../../plugins-md.ts'

export const getStaticPaths = () =>
  enabledLocales()
    .filter((lang) => lang !== DEFAULT_LOCALE)
    .map((lang) => ({ params: { lang } }))

export const GET: APIRoute = ({ params, site }) => catalogMarkdown(params.lang as Locale, site!)
