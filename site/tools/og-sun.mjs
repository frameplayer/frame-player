/*
  Draws the sun of the version 2 card (tools/og.mjs, `v2card`) with the page's
  own star — the shader the hero, the set-up demo and the footer run
  (src/shaders/star.slang, mounted by src/scripts/v2/star-mount.ts) — and
  writes it to tools/v2-sun.jpg: the card's whole background, 1200 × 630.
  Committed, like the cards; run by hand when the shader changes, then
  `bun run og v2`.

  It needs the site's dev server, which is what turns the shader's TypeScript
  into something a browser runs, and a real GPU, which headless Chrome only
  has with the flags below. It refuses the simpler sun.ts fallback: a card
  drawn by it is the low-detail disc this script exists to replace.

  Usage: bun run dev            (in another terminal)
         node tools/og-sun.mjs  [http://localhost:4321]
  Env:   SUN=cx,cy,r  the disc in card pixels from the top left
         TURN=radians how far round the star has turned (which regions face us)
         AT=seconds   the star's own clock when the still is taken
         ROT=degrees  turns the picture about the disc's centre, clockwise
                      (negative: anticlockwise) — the star's own tilt is fixed,
                      and this is how a region on the limb is moved up or down it
         OUT=path     somewhere other than tools/v2-sun.jpg
*/
import puppeteer from 'puppeteer-core'

const SITE = process.argv[2] ?? 'http://localhost:4321'
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const OUT = process.env.OUT ?? new URL('./v2-sun.jpg', import.meta.url).pathname
/* The committed still: the disc raised above the card's middle, and a large
   eruption on its left limb turned 24° down it — towards the bottom left
   corner, short of the words — 14.5 s into the star's own clock. */
const [cx, cy, r] = (process.env.SUN ?? '1560,200,680').split(',').map(Number)
const turn = Number(process.env.TURN ?? (2 * Math.PI) / 3)
const at = Number(process.env.AT ?? 14.5)
const rot = Number(process.env.ROT ?? -24)

const browser = await puppeteer.launch({
  executablePath: CHROME,
  args: ['--use-angle=metal', '--enable-gpu', '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU'],
})
const page = await browser.newPage()
page.on('console', (m) => m.type() === 'warn' && console.warn('page:', m.text()))
await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 2 })
await page.goto(`${SITE}/v2`, { waitUntil: 'networkidle2' })
const kind = await page.evaluate(async ([cx, cy, r, turn, at, rot]) => {
  /* A turned canvas must still cover the card: it is grown on every side by
     as far as the card's farthest corner swings, and turned about the disc. */
  const far = Math.hypot(Math.max(cx, 1200 - cx), Math.max(cy, 630 - cy))
  const m = Math.ceil(far * Math.sin(Math.min(Math.abs(rot), 90) * Math.PI / 180)) + 8
  const w = 1200 + 2 * m, h = 630 + 2 * m
  const canvas = document.createElement('canvas')
  canvas.style.cssText = `position:fixed;left:${-m}px;top:${-m}px;width:${w}px;height:${h}px;z-index:2147483647;`
    + `transform-origin:${cx + m}px ${cy + m}px;transform:rotate(${rot}deg)`
  document.documentElement.append(canvas)
  const { mountSun } = await import('/src/scripts/v2/star-mount.ts')
  let failed = false
  const t0 = performance.now()
  await new Promise((done) => {
    mountSun(canvas, {
      center: [(cx + m) / w, 1 - (cy + m) / h], radius: r / h,
      detail: 1.8, spin: 0.012, halo: 0.42, turn, pace: 1,
      scale: 1, maxPixels: 4 * w * h,
      onUnavailable: () => { failed = true; done() },
      onReady: () => setTimeout(done, at * 1000),
    })
    setTimeout(done, 60_000)
  })
  const c = document.querySelector('canvas[data-kind]') ?? canvas
  return failed ? 'none' : `${c.dataset.kind}/${c.dataset.backend}/${c.dataset.level} ${Math.round(performance.now() - t0)}ms`
}, [cx, cy, r, turn, at, rot])
if (!kind.startsWith('star/')) throw new Error(`the star was not drawn (${kind})`)
await page.screenshot({ path: OUT, type: 'jpeg', quality: 92 })
await browser.close()
console.log('wrote', OUT, kind)
