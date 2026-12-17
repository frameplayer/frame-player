import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE } from '../i18n/index.ts'
import { catalogMarkdown } from '../plugins-md.ts'

export const GET: APIRoute = ({ site }) => catalogMarkdown(DEFAULT_LOCALE, site!)
