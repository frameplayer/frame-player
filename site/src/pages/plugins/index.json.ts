/*
  The catalog's index, which Frame Player 2 reads at this address (src-skathi/src/plugins/index.rs):
  every listed entry, built by the same function the catalog's tools use (plugins/tools/index-file.mjs).
  The Site workflow signs the built file before it deploys it (`index.json.sig`, by
  src-skathi/scripts/plugin-index.mjs); a build without the key — a preview, a fork, a local one —
  has an index no player accepts.

  `sequence` is the revision's place on the branch (`sequenceOf`: a fixed floor plus the count of
  first-parent revisions up to it), not its committer time, which a child may have earlier than its
  parent, and not the build's: the player refuses an index older than the last it took, so an old
  signed index served again, or an older revision built again, changes nothing. A rollback is a new
  commit that reverts, never a re-run. The count needs the whole history: the Site workflow checks out
  every commit (without their trees), and a shallow checkout fails the build in CI.

  An entry's `avatar` is its repository owner's picture beside the index (scripts/plugin-avatars.mjs),
  by path and hash, so the signature covers the picture too; without one there is none. Its `icon` is
  the plugin's own (icons/[id].png.ts), named the same way by `indexOf`.
*/
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { APIRoute } from 'astro'
import { indexOf, revisionsOf, sequenceOf } from '../../../../plugins/tools/index-file.mjs'
import { listedPlugins } from '../../plugins.ts'

export const GET: APIRoute = async () => {
  const now = new Date()
  const entries = (await listedPlugins()).map((p) => ({ ...p.data, ...avatarOf(p.data.repository) }))
  const sequence = sequenceOf(revisionsOf(git), { ci: !!process.env.CI, now: now.getTime() })
  const body = indexOf(entries, sequence, now.toISOString().replace(/\.\d+Z$/, 'Z'))
  return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
}

/** What git prints for these arguments; throws without git. */
function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

/** The repository owner's picture as the index names it, when the build fetched one. */
function avatarOf(repository: string): { avatar?: { path: string; hash: string } } {
  const owner = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(repository)?.[1]?.toLowerCase()
  if (!owner) return {}
  const file = resolve(process.cwd(), 'public', 'plugins', 'avatars', `${owner}.webp`)
  if (!existsSync(file)) return {}
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  return { avatar: { path: `avatars/${owner}.webp`, hash: `sha256:${hash}` } }
}
