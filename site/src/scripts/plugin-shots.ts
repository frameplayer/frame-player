/*
  A plugin's screenshots, one large at a time (components/plugins/Screenshots.astro): a press on one opens
  the dialog, the arrows and their keys go round, Escape or a press beside the picture closes it, and the
  focus goes back to the picture that was open. A press with a modifier stays the link's own.
*/
export function initPluginShots(): void {
  for (const root of document.querySelectorAll<HTMLElement>('[data-shots]')) {
    const links = [...root.querySelectorAll<HTMLAnchorElement>('[data-shot]')]
    const dialog = root.querySelector('dialog')
    const large = root.querySelector<HTMLImageElement>('[data-large]')
    const words = root.querySelector<HTMLElement>('[data-words]')
    if (!dialog || !large || !words) continue
    let at = 0
    const show = (i: number) => {
      at = (i + links.length) % links.length
      const link = links[at]!
      const small = link.querySelector('img')!
      // The small copy stands in its place until the large one is here, and nothing where it is not here
      // either: the last picture never stays under this one's words.
      if (small.complete && small.naturalWidth > 0) large.src = small.currentSrc || small.src
      else large.removeAttribute('src')
      large.width = small.width
      large.height = small.height
      large.alt = small.alt
      large.lang = small.lang || document.documentElement.lang
      const full = new Image()
      full.onload = () => {
        if (links[at] === link) large.src = full.src
      }
      full.src = link.href
      const count = links.length > 1 ? ` ${words.dataset.count!.replace('{n}', String(at + 1))}` : ''
      words.textContent = `${link.dataset.caption}${count}`
      words.lang = link.dataset.lang ?? document.documentElement.lang
    }
    links.forEach((link, i) =>
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        show(i)
        dialog.showModal()
      }),
    )
    dialog.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button')
      if (button?.dataset.step) show(at + Number(button.dataset.step))
      else if (button || e.target === dialog) dialog.close()
    })
    dialog.addEventListener('keydown', (e) => {
      if (links.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault()
      show(at + (e.key === 'ArrowLeft' ? -1 : 1))
    })
    dialog.addEventListener('close', () => links[at]?.focus())
  }
}
