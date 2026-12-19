/**
 * "Ask the docs" (layouts/Docs.astro): Cmd+K, Ctrl+K or the button opens Tolkly's search box, which finds a page as
 * the reader types and answers a question from these pages, each statement with its source.
 *
 * Nothing of it is on the page until it is asked for: the script is another company's, and a reader who never opens
 * the box sends that company nothing. What is typed in it goes there, which the line under the button says. Its own
 * writes to the browser's storage are refused (components/Analytics.astro), so it forgets between pages, on purpose.
 *
 * The project's settings (what it reads, who answers) are in Tolkly, not here; its slug is public, as every page
 * that loads the box names it.
 */
const ENDPOINT = 'https://api.tolkly.io'
const PROJECT = 'frameplayer-t3pe'

type Box = HTMLElement & { open(question?: string): void }

let loading: Promise<Box> | undefined

async function load(): Promise<Box> {
  const script = document.createElement('script')
  script.type = 'module'
  script.src = `${ENDPOINT}/widget.js`
  const failed = new Promise<never>((_, reject) => {
    script.addEventListener('error', () => {
      script.remove()
      reject(new Error('ask: the box did not load'))
    })
  })
  document.head.append(script)
  await Promise.race([customElements.whenDefined('tolkly-search'), failed])
  const box = document.createElement('tolkly-search') as Box
  box.setAttribute('endpoint', ENDPOINT)
  box.setAttribute('project', PROJECT)
  box.setAttribute('theme', 'dark')
  // The box draws a button of its own where it stands; ours is in the sidebar. Its own sheet is added after this one, so
  // the order would not hide it.
  const sheet = new CSSStyleSheet()
  sheet.replaceSync('.trigger { display: none !important }')
  box.shadowRoot?.adoptedStyleSheets.push(sheet)
  // Inside the page's frame, whose tokens its colours are made of (docs.css).
  document.querySelector('.docs-page')!.append(box)
  return box
}

export function initAsk(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-ask]')
  if (!button) return
  let ready = false
  const open = async () => {
    button.setAttribute('aria-busy', 'true')
    try {
      const box = await (loading ??= load())
      ready = true
      box.open()
    } catch {
      // Blocked or offline: the next press tries again, and the titles' own search is right above.
      loading = undefined
      document.getElementById('docs-q')?.focus()
    } finally {
      button.removeAttribute('aria-busy')
    }
  }
  button.addEventListener('click', () => void open())
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat) return
    // By the key's place too: on a Russian layout Ctrl+K is "л".
    const letter = e.key.toLowerCase() === 'k'
    if (!letter && e.code !== 'KeyK') return
    // Once it is there the box listens for the letter itself, and closes on the second press.
    if (ready && letter) return
    e.preventDefault()
    void open()
  })
}
