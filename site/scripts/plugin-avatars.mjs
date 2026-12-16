// The authors' pictures of the plugin catalog (../plugins/*.json), fetched once per build from GitHub
// and published beside the index as `public/plugins/avatars/<owner>.webp`: 96 px square, WebP, at
// most 64 KiB. The index names each by its path and hash (src/pages/plugins/index.json.ts) and the
// player takes one only with that hash (src-skathi/src/plugins/index.rs), so the player never asks
// GitHub or the author anything before the viewer presses. The owner is the repository's.
//
//   node scripts/plugin-avatars.mjs          (the Site workflow runs it before the build)
//
// A picture that cannot be fetched is left out, with a line saying so: the card then has none.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'

const plugins = resolve(process.cwd(), '..', 'plugins')
const out = resolve(process.cwd(), 'public', 'plugins', 'avatars')
const MAX_DOWNLOAD = 2 * 1024 * 1024
export const MAX_AVATAR = 64 * 1024

const owners = new Set(
  readdirSync(plugins)
    .filter((f) => f.endsWith('.json'))
    .map((f) => /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\//.exec(JSON.parse(readFileSync(join(plugins, f), 'utf8')).repository ?? '')?.[1]?.toLowerCase())
    .filter(Boolean),
)

rmSync(out, { recursive: true, force: true })
if (owners.size) mkdirSync(out, { recursive: true })
for (const owner of owners) {
  try {
    const answer = await fetch(`https://github.com/${owner}.png?size=192`, { redirect: 'follow', signal: AbortSignal.timeout(20_000) })
    if (!answer.ok) throw new Error(`answered ${answer.status}`)
    const bytes = Buffer.from(await answer.arrayBuffer())
    if (bytes.length > MAX_DOWNLOAD) throw new Error('larger than 2 MiB')
    let quality = 82
    let webp
    do {
      webp = await sharp(bytes, { limitInputPixels: 4096 * 4096 }).resize(96, 96, { fit: 'cover' }).webp({ quality }).toBuffer()
      quality -= 15
    } while (webp.length > MAX_AVATAR && quality > 20)
    if (webp.length > MAX_AVATAR) throw new Error('does not fit in 64 KiB')
    writeFileSync(join(out, `${owner}.webp`), webp)
    console.log(`plugin-avatars: ${owner} ${webp.length} bytes`)
  } catch (e) {
    console.warn(`plugin-avatars: ${owner}: no picture (${e.message})`)
  }
}
