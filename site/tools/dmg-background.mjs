/*
  Draws the background of Frame Player 2's macOS disk image (the
  drag-to-Applications window): the landing page's own star — the shader the
  hero runs (src/shaders/star.slang, mounted by src/scripts/v2/star-mount.ts) —
  as a still, with the title, an arrow towards Applications and a badge under
  each icon's name. The result is committed; run by hand when the shader or the
  layout changes, then look at it in a real Finder window.

  The geometry is scripts/dmg-settings.py's: 660 × 400 pt of window, 128 pt
  icons centred at (170, 205) and (490, 205), their names in 16 pt at y 278–306,
  and nothing that matters below 372 (a viewer's path bar). The picture itself
  is 440 tall: a system whose title bar is thinner than the 32 pt window_rect
  counts with shows a little more than 400.

  Like tools/og-sun.mjs it needs the site's dev server and a real GPU, and it
  refuses the simpler sun.ts. Unlike it, it does not wait for the star's clock:
  the page's clock is set to the second the still is taken at.

  Usage: bun run dev                   (in another terminal)
         node tools/dmg-background.mjs [http://localhost:4321]
  Env:   OUT=path     somewhere other than ../src-skathi/dmg/background.tiff
*/
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const SITE = process.argv[2] ?? 'http://localhost:4321'
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const OUT = process.env.OUT ?? fileURLToPath(new URL('../../src-skathi/dmg/background.tiff', import.meta.url))
const W = 660, H = 440

/* The limb rises from the bottom edge and both icons stand on it. */
const SUN = { cx: 330, cy: 1133, r: 900, turn: 0, at: 8, halo: 0.2 }

/* Finder draws a name as bare text and never looks at what is behind it: black
   over a picture, in a dark system too (seen on macOS 26). So the badge is
   light, and wide enough for "Frame Player 2.app" — the extension shows on a
   Mac set to show them all. Finder centres a name half a point left of its
   icon, and the badge is centred on the name. */
const badge = (x, width) => `<rect x="${x - width / 2}" y="275" width="${width}" height="29" rx="14.5" fill="#f0a273"
  style="filter:drop-shadow(0 2px 6px rgba(20,4,0,.35))"/>`

/* A line lit towards its head, and an open chevron at the end. */
const ARROW = `
  <defs>
    <linearGradient id="a" gradientUnits="userSpaceOnUse" x1="262" y1="0" x2="396" y2="0">
      <stop offset="0" stop-color="#ff9a45" stop-opacity="0"/>
      <stop offset=".45" stop-color="#ffb35f" stop-opacity=".75"/>
      <stop offset="1" stop-color="#fff2dc"/>
    </linearGradient>
  </defs>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="3"
    style="filter:drop-shadow(0 0 5px rgba(255,140,50,.75))">
    <path stroke="url(#a)" d="M262 193 Q330 170 396 190"/>
    <path stroke="#fff2dc" d="M385.5 179.5 L397.5 190.5 L383 197.5"/>
  </g>`

const onest = readFileSync(new URL('../node_modules/@fontsource-variable/onest/files/onest-latin-wght-normal.woff2', import.meta.url)).toString('base64')
const html = `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: Onest; src: url(data:font/woff2;base64,${onest}); font-weight: 100 900; }
  html, body { margin: 0; width: ${W}px; height: ${H}px; background: #040407; overflow: hidden; }
  .under, svg { position: absolute; inset: 0; }
  .under { background: linear-gradient(180deg, rgba(4,4,7,.78), rgba(4,4,7,.5) 34%, rgba(4,4,7,0) 58%); }
  .title { position: absolute; left: 0; right: 0; top: 38px; text-align: center; color: #fff6ea;
    font: 600 30px/1.2 Onest; letter-spacing: -.025em; }
</style>
<div class="under"></div>
<div class="title">Frame Player 2</div>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${badge(169, 168)}${badge(489, 132)}${ARROW}</svg>`

const browser = await puppeteer.launch({
  executablePath: CHROME,
  args: ['--use-angle=metal', '--enable-gpu', '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU'],
})
try {
  const page = await browser.newPage()
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 2 })
  /* Any page of the site will do for the address; its own suns would only
     take the GPU. */
  await page.goto(`${SITE}/robots.txt`)
  await page.setContent(html)
  const kind = await page.evaluate(async (W, H, { cx, cy, r, turn, at, halo }) => {
    await document.fonts.load('600 30px Onest')
    const canvas = document.createElement('canvas')
    canvas.style.cssText = `position:absolute;inset:0;width:${W}px;height:${H}px`
    document.body.prepend(canvas)
    const { mountSun } = await import('/src/scripts/v2/star-mount.ts')
    let now = 0
    performance.now = () => now
    let failed = false
    await new Promise((done, late) => {
      mountSun(canvas, {
        center: [cx / W, 1 - cy / H], radius: r / H,
        detail: 1.8, spin: 0, halo, turn, pace: 1, scale: 1, maxPixels: 4 * W * H,
        onUnavailable: () => { failed = true; done() },
        /* Born at 0; every frame after the first is drawn at `at`. */
        onReady: () => { now = at * 1000; setTimeout(done, 700) },
      })
      /* `data-kind` is set before the shaders are ready, so it proves nothing here. */
      setTimeout(() => late(new Error('the star was not ready in 30 s')), 30_000)
    })
    const c = document.querySelector('canvas')
    return failed ? 'none' : `${c.dataset.kind}/${c.dataset.backend}/${c.dataset.level}`
  }, W, H, SUN)
  if (!kind.startsWith('star/')) throw new Error(`the star was not drawn (${kind})`)
  const tmp = mkdtempSync(join(tmpdir(), 'fp-dmg-'))
  const x1 = join(tmp, '1x.png'), x2 = join(tmp, '2x.png')
  await page.screenshot({ path: x2 })
  const sips = (...args) => execFileSync('/usr/bin/sips', args.map(String), { stdio: 'ignore' })
  const srgb = '/System/Library/ColorSync/Profiles/sRGB Profile.icc'
  sips('-z', H, W, x2, '--out', x1)
  for (const [f, dpi] of [[x1, 72], [x2, 144]]) {
    /* Two calls: together, the profile loses the resolution. */
    sips('--embedProfile', srgb, f)
    sips('-s', 'dpiWidth', dpi, '-s', 'dpiHeight', dpi, f)
  }
  execFileSync('/usr/bin/tiffutil', ['-cathidpicheck', x1, x2, '-out', OUT], { stdio: 'ignore' })
  rmSync(tmp, { recursive: true })
  console.log('wrote', OUT, kind)
} finally {
  await browser.close()
}
