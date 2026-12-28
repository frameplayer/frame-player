import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE } from '../i18n/index.ts'
import { v2Markdown } from '../v2-md.ts'

export const GET: APIRoute = ({ site }) => v2Markdown(DEFAULT_LOCALE, site!)
