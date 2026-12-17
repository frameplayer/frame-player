/*
  Draws the sun of the version 2 card (tools/og.mjs, `v2card`) with the page's
  own shader — the one on the screen of the hero (src/scripts/v2/sun.ts) — and
  writes it to tools/v2-sun.jpg: the card's whole background, 1200 × 630, a
  wide arc of the disc along the right edge. Committed, like the cards; run by hand when
  the shader changes, then `bun run og v2`.

  It needs the site's dev server, which is what turns the shader's TypeScript
  into something a browser runs, and a real GPU, which headless Chrome only
  has with the flags below.

  Usage: bun run dev            (in another terminal)
         node tools/og-sun.mjs  [http://localhost:4321]
*/
import puppeteer from 'puppeteer-core'

const SITE = process.argv[2] ?? 'http://localhost:4321'
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const OUT = new URL('./v2-sun.jpg', import.meta.url).pathname

const browser = await puppeteer.launch({ executablePath: CHROME, args: ['--use-angle=metal', '--enable-gpu'] })
const page = await browser.newPage()
await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 2 })
await page.goto(`${SITE}/v2`, { waitUntil: 'networkidle2' })
/* Where the disc is, in the card's pixels from its top left: centre and radius.
   `SUN=1200,315,380` tries another place without editing this file. */
const [cx, cy, r] = (process.env.SUN ?? '1560,315,680').split(',').map(Number)
const ok = await page.evaluate(async ([cx, cy, r]) => {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647'
  document.documentElement.append(canvas)
  const { mountSun } = await import('/src/scripts/v2/sun.ts')
  return !!mountSun(canvas, { center: [cx / 1200, 1 - cy / 630], radius: r / 630, detail: 1.5, spin: 0.012, halo: 0.42, scale: 2, maxPixels: 4_000_000 })
}, [cx, cy, r])
if (!ok) throw new Error('no WebGL: the sun was not drawn')
await new Promise((r) => setTimeout(r, 3000))
await page.screenshot({ path: OUT, type: 'jpeg', quality: 92 })
await browser.close()
console.log('wrote', OUT)
