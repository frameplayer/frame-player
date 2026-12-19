/*
  `/plugins/install#<owner>/<repository>` (views/PluginFrom.astro): shows the state its fragment calls for.
  Unlike a listed plugin's page (plugin-open.ts) it never opens the player by itself: nobody here has seen
  the plugin, and the page says so before the press.
*/
import { namedBy, repositoryLink } from '../plugin-from.ts'

export function initPluginFrom(): void {
  const root = document.querySelector<HTMLElement>('[data-from]')
  if (!root) return
  /* The same page in another language would come up without its fragment. */
  const languages = [...document.querySelectorAll<HTMLAnchorElement>('a[href$="/plugins/install"]')]
  const show = () => {
    const named = namedBy(location.hash)
    for (const part of root.querySelectorAll<HTMLElement>('[data-when]')) part.hidden = part.dataset.when !== named.kind
    if (named.kind === 'repository') {
      const repository = root.querySelector<HTMLAnchorElement>('[data-repository]')!
      repository.textContent = `github.com/${named.repository}`
      repository.href = `https://github.com/${named.repository}`
      root.querySelector<HTMLAnchorElement>('[data-open]')!.href = repositoryLink(named.repository)
    }
    for (const link of languages) link.hash = location.hash
  }
  addEventListener('hashchange', show)
  show()
}
