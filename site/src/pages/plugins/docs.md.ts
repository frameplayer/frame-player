/* `/plugins/docs` as Markdown: the first page of the plugin documentation. See src/plugin-docs.ts. */
import type { APIRoute } from 'astro'
import { twinResponse } from '../../plugin-docs-routes.ts'

export const GET: APIRoute = ({ site }) => twinResponse('', site!)
