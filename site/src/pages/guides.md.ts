import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE } from '../i18n/index.ts'
import { guidesMarkdown } from '../guides-md.ts'

export const GET: APIRoute = ({ site }) => guidesMarkdown(DEFAULT_LOCALE, site!)
