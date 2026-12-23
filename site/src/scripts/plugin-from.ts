/*
  `/plugins/install#<owner>/<repository>` (views/PluginFrom.astro): shows the state its fragment calls for.
  Unlike a listed plugin's page (plugin-open.ts) it never opens the player by itself: nobody here has seen
  the plugin, and the page says so before the press.
*/
import { namedBy, releaseOf, repositoryLink, RELEASES, type Release } from '../plugin-from.ts'

/** How long GitHub is waited for before the button is offered without its answer. */
const WAIT_MS = 4000

/** What the repository's releases say, or `ready` when GitHub cannot be asked: the player asks it again. */
async function releaseIn(repository: string): Promise<Release | 'missing'> {
  try {
    const signal = AbortSignal.timeout(WAIT_MS)
    const ask = (path: string) => fetch(`https://api.github.com/repos/${repository}/${path}`, { headers: { accept: 'application/vnd.github+json' }, signal })
    // The latest release first, as the player asks: a 404 there is also a repository with betas only.
    const latest = await ask('releases/latest')
    if (latest.ok) {
      const answer = await latest.json()
      if (releaseOf([], answer) !== 'none') return releaseOf([], answer)
    } else if (latest.status !== 404) {
      return 'ready'
    }
    const list = await ask(`releases?per_page=${RELEASES}`)
    if (list.status === 404) return 'missing'
    if (!list.ok) return 'ready'
    return releaseOf(await list.json())
  } catch {
    return 'ready'
  }
}

export function initPluginFrom(): void {
  const root = document.querySelector<HTMLElement>('[data-from]')
  if (!root) return
  /* The same page in another language would come up without its fragment. */
  const languages = [...document.querySelectorAll<HTMLAnchorElement>('a[href$="/plugins/install"]')]
  let asked = 0
  const release = (state: Release | 'missing' | null) => {
    for (const part of root.querySelectorAll<HTMLElement>('[data-release]')) part.hidden = part.dataset.release !== state
  }
  const show = () => {
    const named = namedBy(location.hash)
    for (const part of root.querySelectorAll<HTMLElement>('[data-when]')) part.hidden = part.dataset.when !== named.kind
    if (named.kind === 'repository') {
      const repository = root.querySelector<HTMLAnchorElement>('[data-repository]')!
      repository.textContent = `github.com/${named.repository}`
      repository.href = `https://github.com/${named.repository}`
      root.querySelector<HTMLAnchorElement>('[data-open]')!.href = repositoryLink(named.repository)
      root.querySelector<HTMLAnchorElement>('[data-releases]')!.href = `https://github.com/${named.repository}/releases`
      release(null)
      const turn = ++asked
      void releaseIn(named.repository).then((state) => turn === asked && release(state))
    }
    for (const link of languages) link.hash = location.hash
  }
  addEventListener('hashchange', show)
  show()
}
