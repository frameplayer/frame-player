/*
  The catalog's category filter (views/Plugins.astro): one category at a time,
  or all of them. The row is `hidden` in the markup, so without scripts there
  is no switch that does nothing, only the whole list. The place kept for the
  reader's own plugin has no category and always stays.
*/
export function initPluginFilter(): void {
  const row = document.querySelector<HTMLElement>('.pc-filter')
  if (!row) return
  const cards = document.querySelectorAll<HTMLElement>('.pc-shelf > li[data-category]')
  const buttons = row.querySelectorAll<HTMLButtonElement>('button')
  row.hidden = false
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const want = button.dataset.category
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button))
      for (const card of cards) card.hidden = !!want && card.dataset.category !== want
    })
  }
}
