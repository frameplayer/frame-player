/*
  The listed plugins' coloured icons, `plugins/icons/<id>.png` of the repository, beside the index that
  names each by its path and hash (index.json.ts). Byte for byte: the player holds them to that hash.
*/
import type { APIRoute } from 'astro'
import { listedPlugins } from '../../../plugins.ts'

export const getStaticPaths = async () =>
  (await listedPlugins()).filter((p) => p.icon).map((p) => ({ params: { id: p.id }, props: { icon: p.icon } }))

export const GET: APIRoute = ({ props }) => new Response(props.icon, { headers: { 'Content-Type': 'image/png' } })
