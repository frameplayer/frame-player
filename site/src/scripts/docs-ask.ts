/**
 * "Ask the docs" (layouts/Docs.astro): Cmd+K, Ctrl+K or the button opens Tolkly's search box, which finds a page as
 * the reader types and answers a question from these pages, each statement with its source.
 *
 * Its code is fetched once the page has loaded and the browser is idle: three files one after another, over a second
 * of waiting if they start at the press. That fetch is all a reader who never opens the box sends to Tolkly. What is
 * typed in it goes there too, which the line under the button says. Its own writes to the browser's storage are
 * refused (components/Analytics.astro), so it forgets between pages, on purpose.
 *
 * The project's settings (what it reads, who answers) are in Tolkly, not here; its slug is public, as every page
 * that loads the box names it.
 */
const ENDPOINT = 'https://api.tolkly.io'
const PROJECT = 'frameplayer-t3pe'

type Box = HTMLElement & { open(question?: string): void }

/** Longer than the script's own tries, three addresses at 2.5 s each; it gives up without an error. */
const GIVE_UP_MS = 10_000

let loading: Promise<Box> | undefined
let attempts = 0

async function load(): Promise<Box> {
  const script = document.createElement('script')
  script.type = 'module'
  // A module that has run does not run again from the same address, so another try needs another one.
  script.src = `${ENDPOINT}/widget.js${attempts ? `?try=${attempts}` : ''}`
  attempts++
  let timer: ReturnType<typeof setTimeout> | undefined
  const failed = new Promise<never>((_, reject) => {
    const fail = () => {
      script.remove()
      reject(new Error('ask: the box did not load'))
    }
    script.addEventListener('error', fail)
    timer = setTimeout(fail, GIVE_UP_MS)
  })
  document.head.append(script)
  await Promise.race([customElements.whenDefined('tolkly-search'), failed]).finally(() => clearTimeout(timer))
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

/** The box has drawn itself, and from then on listens for Cmd+K on its own: it does both in one step. */
const listening = (): boolean => !!document.querySelector('tolkly-search')?.shadowRoot?.querySelector('.overlay')

/** After the page's own files, so that the box never competes with them. Safari has no idle callback. */
function whenIdle(run: () => void): void {
  const wait = () => ('requestIdleCallback' in window ? requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 500))
  if (document.readyState === 'complete') wait()
  else addEventListener('load', wait, { once: true })
}

export function initAsk(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-ask]')
  if (!button) return
  // A failure is forgotten, so that the next press tries again.
  const ensure = () =>
    (loading ??= load().catch((e) => {
      loading = undefined
      throw e
    }))
  const open = async () => {
    button.setAttribute('aria-busy', 'true')
    try {
      const box = await ensure()
      box.open()
    } catch {
      // Blocked or offline: the titles' own search is right above.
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
    // The box takes the letter itself once it is drawn, and closes on the second press; opening it here as well would
    // have it close at once.
    if (letter && listening()) return
    e.preventDefault()
    void open()
  })
  whenIdle(() => void ensure().catch(() => {}))
}
