/*
  The "Install in Frame Player" button of a plugin's page (views/Plugin.astro). A browser says nothing
  when no application owns `frameplayer2:`, so the page cannot know the player opened; what it can
  see is that it lost the front — the page hidden or the window blurred by a dialog or the player.
  If neither happens within 1.5 s of the press, the panel under the button offers the download. It
  appears once and stays; pressing again starts the wait again.
*/
const WAIT_MS = 1500

export function initPluginInstall(): void {
  for (const root of document.querySelectorAll<HTMLElement>('[data-plugin-install]')) {
    const button = root.querySelector<HTMLAnchorElement>('[data-install]')
    const panel = root.querySelector<HTMLElement>('[data-fallback]')
    if (!button || !panel) continue
    let timer: number | undefined
    const left = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
    }
    button.addEventListener('click', () => {
      left()
      timer = window.setTimeout(() => {
        timer = undefined
        if (document.visibilityState === 'visible' && document.hasFocus()) panel.hidden = false
      }, WAIT_MS)
    })
    window.addEventListener('blur', left)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') left()
    })
  }
}
