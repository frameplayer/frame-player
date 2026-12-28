import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedPages } from './sitemap-diff.ts'

const map = (pages: Record<string, string>): string =>
  `<urlset>${Object.entries(pages)
    .map(([loc, date]) => `<url><loc>${loc}</loc>${date && `<lastmod>${date}</lastmod>`}<xhtml:link rel="alternate" href="${loc}"/></url>`)
    .join('\n')}</urlset>`

test('a page added or dated anew is sent, the rest is not', () => {
  const before = map({ 'https://x.test/': '2026-01-01', 'https://x.test/a': '2026-01-01', 'https://x.test/b': '' })
  const after = map({ 'https://x.test/': '2026-01-01', 'https://x.test/a': '2026-02-01', 'https://x.test/b': '', 'https://x.test/c': '' })
  assert.deepEqual(changedPages(before, after), ['https://x.test/a', 'https://x.test/c'])
})

test('nothing is sent when what was live is unknown', () => {
  assert.deepEqual(changedPages('', map({ 'https://x.test/': '2026-01-01' })), [])
})
