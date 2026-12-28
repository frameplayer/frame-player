/*
  Tells the search engines behind IndexNow (Bing, Yandex, Naver, Seznam) which
  pages a deploy changed: those the new sitemap adds or dates anew against the
  one that was live before it. Google does not take part; it gets the sitemap.

      node tools/indexnow.ts <the sitemap before> <the sitemap after>
*/
import { readFile } from 'node:fs/promises'
import { changedPages } from '../src/sitemap-diff.ts'

/* Public by design: `/<key>.txt` on the site (public/) proves whose it is. */
const KEY = 'fbf3cf161df1266f4864001c40b3ae20'

const [before, after] = process.argv.slice(2)
if (!before || !after) throw new Error('usage: indexnow.ts <the sitemap before> <the sitemap after>')

const urlList = changedPages(await readFile(before, 'utf8'), await readFile(after, 'utf8'))
if (urlList.length === 0) {
  console.log('indexnow: no page changed')
} else {
  const { origin, host } = new URL(urlList[0]!)
  const answer = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key: KEY, keyLocation: `${origin}/${KEY}.txt`, urlList }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!answer.ok) throw new Error(`indexnow: ${answer.status} ${await answer.text()}`)
  console.log(`indexnow: ${urlList.length} pages, ${answer.status}`)
}
