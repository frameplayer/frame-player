/* Every other page of the plugin documentation as Markdown, at its address plus `.md`. */
import type { APIRoute } from 'astro'
import { DOCS } from '../../../plugin-docs.ts'
import { twinResponse } from '../../../plugin-docs-routes.ts'

export function getStaticPaths() {
  return DOCS.filter((d) => d.slug).map((d) => ({ params: { slug: d.slug } }))
}

export const GET: APIRoute = ({ params, site }) => twinResponse(params.slug!, site!)
