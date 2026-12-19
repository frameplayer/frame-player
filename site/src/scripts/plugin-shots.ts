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
    let byKey = false
    /* The large copies by address, kept so that one already here is shown at once. */
    const fulls = new Map<string, HTMLImageElement>()
    const full = (link: HTMLAnchorElement) => {
      let image = fulls.get(link.href)
      if (!image) {
        image = new Image()
        image.src = link.href
        fulls.set(link.href, image)
      }
      return image
    }
    const show = (i: number) => {
      at = (i + links.length) % links.length
      const link = links[at]!
      const small = link.querySelector('img')!
      const image = full(link)
      const here = (i: HTMLImageElement) => i.complete && i.naturalWidth > 0
      // The picture has the large copy's size from the start (it is in the strip's markup), whichever copy is in
      // it, and stands in a frame that takes every picture of the strip: nothing moves from one to the next.
      dialog.style.setProperty('--w', small.getAttribute('width'))
      dialog.style.setProperty('--h', small.getAttribute('height'))
      // The small copy stands in its place until the large one is here, and nothing where it is not here
      // either: the last picture never stays under this one's words.
      if (here(image)) large.src = image.src
      else {
        if (here(small)) large.src = small.currentSrc || small.src
        else {
          large.removeAttribute('src')
          // A lazy one may come after this, and the large one not at all.
          small.addEventListener('load', () => links[at] === link && !large.src && (large.src = small.currentSrc), { once: true })
        }
        image.decode().then(
          () => {
            if (links[at] === link) large.src = image.src
          },
          // Asked for again the next time it is opened.
          () => fulls.delete(link.href),
        )
      }
      large.alt = small.alt
      large.lang = small.lang || document.documentElement.lang
      const count = links.length > 1 ? ` ${words.dataset.count!.replace('{n}', String(at + 1))}` : ''
      words.textContent = `${link.dataset.caption}${count}`
      words.lang = link.dataset.lang ?? document.documentElement.lang
      // The two beside it, for the next press.
      if (links.length > 1) for (const step of [1, -1]) full(links[(at + step + links.length) % links.length]!)
    }
    links.forEach((link, i) =>
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        show(i)
        byKey = e.detail === 0
        dialog.showModal()
        dialog.focus()
      }),
    )
    dialog.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button')
      if (button?.dataset.step) {
        show(at + Number(button.dataset.step))
        // A pressed button would be ringed at the next arrow key. One reached with Tab keeps the focus.
        if (e.detail > 0) dialog.focus()
      } else if (button || e.target === dialog || e.target === large.parentElement) dialog.close()
    })
    dialog.addEventListener('keydown', (e) => {
      if (links.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault()
      show(at + (e.key === 'ArrowLeft' ? -1 : 1))
    })
    // The ring on the strip's picture is for somebody who came by the keyboard.
    dialog.addEventListener('close', () => links[at]?.focus({ focusVisible: byKey } as FocusOptions))

    // The strip fades at an end there is more beyond, like the rows of the player's start screen.
    const strip = root.querySelector('ul')
    if (!strip) continue
    const fade = () => {
      const left = strip.scrollWidth - strip.clientWidth - strip.scrollLeft
      strip.style.setProperty('--fade-a', strip.scrollLeft > 1 ? '72px' : '0px')
      strip.style.setProperty('--fade-b', left > 1 ? '72px' : '0px')
    }
    strip.addEventListener('scroll', fade, { passive: true })
    new ResizeObserver(fade).observe(strip)
  }
}
