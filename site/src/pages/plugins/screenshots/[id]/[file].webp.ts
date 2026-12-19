/*
  The screenshots of the listed plugins (`plugins/screenshots/<id>/` of the repository) as the pages show them:
  each made again as a WebP at the widths of `SHOT_WIDTHS`, which drops whatever else the author's file carried.
*/
import type { APIRoute } from 'astro'
import sharp from 'sharp'
import { listedPlugins } from '../../../../plugins.ts'

export const getStaticPaths = async () =>
  (await listedPlugins()).flatMap((p) =>
    p.shots.flatMap((shot) => shot.widths.map((width) => ({ params: { id: p.id, file: `${shot.name}-${width}` }, props: { bytes: shot.bytes, width } }))),
  )

export const GET: APIRoute = async ({ props }) => {
  const webp = await sharp(props.bytes, { limitInputPixels: 3840 * 2400 }).rotate().resize({ width: props.width, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer()
  return new Response(new Uint8Array(webp), { headers: { 'Content-Type': 'image/webp' } })
}
