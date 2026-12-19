import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE } from '../../i18n/index.ts'
import { fromMarkdown } from '../../plugins-md.ts'

export const GET: APIRoute = ({ site }) => fromMarkdown(DEFAULT_LOCALE, site!)
