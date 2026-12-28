/** Each address of a sitemap with its `lastmod`, empty where it has none. */
function entries(xml: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const [, body] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(body!)?.[1]
    if (loc) found.set(loc, /<lastmod>([^<]+)<\/lastmod>/.exec(body!)?.[1] ?? '')
  }
  return found
}

/**
 * The addresses `after` adds or dates anew. A `before` that is no sitemap (an
 * error page, an empty file) gives none: the whole site is never sent at once.
 */
export function changedPages(before: string, after: string): string[] {
  const old = entries(before)
  if (old.size === 0) return []
  return [...entries(after)].filter(([loc, date]) => old.get(loc) !== date).map(([loc]) => loc)
}
