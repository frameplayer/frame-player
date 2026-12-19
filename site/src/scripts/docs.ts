/**
 * The plugin documentation's few behaviours (layouts/Docs.astro). Each one is an addition to a page that works
 * without it: the search and Copy page are there only with a script (the `js` class, set in the head before the
 * first paint, so neither appears a frame late and moves the page), the menu is a link to the
 * sidebar's fragment until this turns it into a toggle, and the headings on the right are links whether or not
 * the one in view is marked.
 */
interface Entry {
  t: string
  u: string
  h: [string, string][]
}

export function initDocs(): void {
  const words = document.querySelector<HTMLElement>('[data-docs-words]')?.dataset ?? {}
  codeCopy(words.labelCopy ?? 'Copy', words.labelCopied ?? 'Copied')
  copyPage()
  menu()
  search(words.labelNone ?? 'Nothing found')
  headingInView()
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

function flash(el: HTMLElement, label: HTMLElement, done: string): void {
  const idle = label.textContent
  label.textContent = done
  el.classList.add('done')
  setTimeout(() => {
    label.textContent = idle
    el.classList.remove('done')
  }, 1600)
}

function codeCopy(word: string, done: string): void {
  for (const pre of document.querySelectorAll<HTMLElement>('.docs-prose pre')) {
    // The button stands in a frame around the block rather than in it: inside, it scrolled away with a long line.
    const frame = document.createElement('div')
    frame.className = 'code-frame'
    pre.replaceWith(frame)
    frame.append(pre)
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'code-copy'
    button.textContent = word
    button.addEventListener('click', async () => {
      const code = pre.querySelector('code')?.innerText ?? pre.innerText
      if (await copy(code.replace(/\n$/, ''))) flash(button, button, done)
    })
    frame.append(button)
  }
}

/** The page's Markdown twin onto the clipboard: what a reader hands an assistant. */
function copyPage(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-copy-page]')
  if (!button) return
  // Only where the page is not served securely: rare, and then the button goes.
  if (!navigator.clipboard) return void (button.hidden = true)
  const label = button.querySelector<HTMLElement>('span')!
  button.addEventListener('click', async () => {
    const answer = await fetch(button.dataset.copyPage!, { headers: { Accept: 'text/markdown' } }).catch(() => null)
    if (answer?.ok && (await copy(await answer.text()))) flash(button, label, button.dataset.done ?? '')
  })
}

function menu(): void {
  const button = document.querySelector<HTMLAnchorElement>('[data-menu]')
  const side = document.getElementById('docs-nav')
  const close = document.querySelector<HTMLAnchorElement>('[data-menu-close]')
  if (!button || !side) return
  const set = (open: boolean) => {
    side.classList.toggle('open', open)
    button.setAttribute('aria-expanded', String(open))
    document.documentElement.style.overflow = open ? 'hidden' : ''
  }
  button.addEventListener('click', (e) => {
    e.preventDefault()
    set(!side.classList.contains('open'))
  })
  close?.addEventListener('click', (e) => {
    e.preventDefault()
    set(false)
  })
  side.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) set(false)
  })
  // The sheet is only a sheet in a narrow window: one widened past it leaves no sheet to close, and no lock.
  matchMedia('(max-width: 860px)').addEventListener('change', (e) => {
    if (!e.matches) set(false)
  })
  // An address ending in #docs-nav opens the sheet as the class does: with a script the `:target` rule is off
  // (docs.css), so the fragment is turned into the state this closes, and taken out of the address.
  const fromFragment = () => {
    if (location.hash !== '#docs-nav') return
    history.replaceState(history.state, '', location.pathname + location.search)
    if (matchMedia('(max-width: 860px)').matches) set(true)
  }
  fromFragment()
  addEventListener('hashchange', fromFragment)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && side.classList.contains('open')) set(false)
  })
}

/** Titles and headings of every page, filtered as the reader types; `/` goes to the field, arrows through hits. */
function search(none: string): void {
  const box = document.querySelector<HTMLElement>('[data-find]')
  const input = document.getElementById('docs-q') as HTMLInputElement | null
  const hits = document.querySelector<HTMLElement>('[data-hits]')
  const nav = document.querySelector<HTMLElement>('[data-docs-nav]')
  const data = document.getElementById('docs-index')?.textContent
  if (!box || !input || !hits || !nav || !data) return
  const pages = JSON.parse(data) as Entry[]
  const rows = pages.flatMap((p) => [
    { label: p.t, page: '', url: p.u, words: p.t.toLowerCase() },
    ...p.h.map(([text, id]) => ({ label: text, page: p.t, url: `${p.u}#${id}`, words: `${text} ${p.t}`.toLowerCase() })),
  ])
  let at = 0

  const draw = () => {
    const q = input.value.trim().toLowerCase()
    nav.hidden = q !== ''
    hits.hidden = q === ''
    // An empty field leaves no hits behind for Enter to follow.
    if (!q) return hits.replaceChildren()
    const terms = q.split(/\s+/)
    const found = rows.filter((r) => terms.every((t) => r.words.includes(t))).slice(0, 12)
    at = 0
    hits.replaceChildren(
      ...(found.length
        ? found.map((r, i) => {
            const li = document.createElement('li')
            const a = document.createElement('a')
            a.href = r.url
            a.textContent = r.label
            if (r.page) {
              const small = document.createElement('small')
              small.textContent = r.page
              a.append(small)
            }
            if (i === 0) a.classList.add('on')
            li.append(a)
            return li
          })
        : [Object.assign(document.createElement('li'), { className: 'none', textContent: none })]),
    )
  }

  const move = (by: number) => {
    const links = [...hits.querySelectorAll('a')]
    if (!links.length) return
    links[at]?.classList.remove('on')
    at = (at + by + links.length) % links.length
    links[at]!.classList.add('on')
    links[at]!.scrollIntoView({ block: 'nearest' })
  }

  input.addEventListener('input', draw)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
    else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
    else if (e.key === 'Enter' && input.value.trim()) hits.querySelectorAll('a')[at]?.click()
    else if (e.key === 'Escape') ((input.value = ''), draw(), input.blur())
  })
  document.addEventListener('keydown', (e) => {
    // The first of the path, not the target: a "/" typed in the Ask box (docs-ask.ts) is typed inside its shadow root.
    const target = e.composedPath()[0] as HTMLElement
    if (e.key !== '/' || e.metaKey || e.ctrlKey || target.closest?.('input, textarea, [contenteditable]')) return
    e.preventDefault()
    input.focus()
  })
}

/** The heading the reader is under, marked on the right: read once a frame while the page scrolls, no more. */
function headingInView(): void {
  const links = new Map([...document.querySelectorAll<HTMLAnchorElement>('[data-toc]')].map((a) => [a.dataset.toc!, a]))
  if (!links.size) return
  const heads = [...links.keys()].map((id) => document.getElementById(id)).filter((h): h is HTMLElement => !!h)
  let current: HTMLAnchorElement | undefined
  const mark = () => {
    // The last heading above a line a little under the header.
    const line = 120
    let found = heads[0]
    for (const h of heads) if (h.getBoundingClientRect().top <= line) found = h
    const link = found && links.get(found.id)
    if (link === current) return
    current?.classList.remove('on')
    link?.classList.add('on')
    current = link
  }
  let queued = false
  addEventListener('scroll', () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => ((queued = false), mark()))
  }, { passive: true })
  mark()
}
