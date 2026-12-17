/**
 * The invitation page, from the Go relay's own files: the markup
 * (`services/relay/page.html`), the words (`page.json`) and the icon. The
 * reasons behind the page are in `services/relay/page.go`.
 *
 * The markup is a Go template using two of its features, a value and a flat
 * `if`, so those two are all that is understood here.
 */

import favicon from '../../relay/favicon.svg'
import template from '../../relay/page.html'
import texts from '../../relay/page.json'

export { favicon }

export const DOWNLOAD_PAGE = 'https://github.com/frameplayer/frame-player/releases/latest'

const escape = (s: string) => s.replace(/[&<>"'+]/g, (c) => `&#${c.charCodeAt(0)};`)

export function render(source: string, values: Record<string, string | boolean>): string {
  const value = (name: string) => {
    const v = values[name]
    if (v === undefined) throw new Error(`page.html asks for ${name}`)
    return v
  }
  // `if`s do not nest. The one that has an `else` contains others in its
  // second half, so the outermost is found by matching depth.
  const expand = (s: string): string => {
    const open = /\{\{if (not )?\.(\w+)\}\}/.exec(s)
    if (!open) return s
    let depth = 1
    let otherwise = -1
    const token = /\{\{(if [^}]*|else|end)\}\}/g
    token.lastIndex = open.index + open[0].length
    for (let m = token.exec(s); m; m = token.exec(s)) {
      if (m[1] === 'else') {
        if (depth === 1) otherwise = m.index
      } else if (m[1] === 'end') depth -= 1
      else depth += 1
      if (depth > 0) continue
      const start = open.index + open[0].length
      const yes = s.slice(start, otherwise < 0 ? m.index : otherwise)
      const no = otherwise < 0 ? '' : s.slice(otherwise + '{{else}}'.length, m.index)
      const chosen = Boolean(value(open[2])) !== Boolean(open[1]) ? yes : no
      return s.slice(0, open.index) + expand(chosen) + expand(s.slice(token.lastIndex))
    }
    throw new Error('page.html: an if without its end')
  }
  return expand(source.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')).replace(
    /\{\{\.([\w.]+)\}\}/g,
    (_, name: string) => escape(String(value(name))),
  )
}

/** Russian or English, whichever `Accept-Language` names first; English for neither. */
export function languageOf(header: string): 'ru' | 'en' {
  for (const part of header.split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase()
    if (tag === 'ru' || tag.startsWith('ru-')) return 'ru'
    if (tag === 'en' || tag.startsWith('en-')) return 'en'
  }
  return 'en'
}

/** `version` is the link's `?v=`: the player that made it is offered first. */
export function joinPage(code: string, language: 'ru' | 'en', version: string | null, gone: boolean): string {
  const text = texts[language]
  const v1 = { href: `frameplayer://join/${code}`, label: text.Open }
  const v2 = { href: `frameplayer2://join/${code}`, label: text.Open2 }
  const [first, second] = version === '2' ? [v2, v1] : [v1, v2]
  return render(template, {
    ...text,
    Code: code,
    Gone: gone,
    Download: DOWNLOAD_PAGE,
    'First.Href': first.href,
    'First.Label': first.label,
    'Second.Href': second.href,
    'Second.Label': second.label,
  })
}
