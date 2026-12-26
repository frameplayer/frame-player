/*
  Renders the link card, one card per guide page, and the touch icon with the
  browser that is already on this machine, and writes them into `public/`. They are committed, so this runs
  by hand when the design changes — never in CI, where there is no browser and
  no reason to re-render a file that did not change.

  Usage: bun run og        every card
         bun run og v2     only the version 2 beta's
*/
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'

const run = promisify(execFile)
const CHROME =
  process.env.CHROME ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const MARK = `<svg viewBox="0 0 24 24" width="76" height="76" aria-hidden="true">
  <path fill="none" stroke="#818cf8" stroke-width="2.4" stroke-linecap="round"
    d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"/>
  <path fill="#818cf8" stroke="#818cf8" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z"/>
</svg>`

/*
  The card's words, per language. A copy of three strings the site keeps in
  src/i18n/ — this tool is plain Node and cannot import TypeScript, and the
  cards are redrawn by hand anyway; the headline is `hero.title`, keep the two
  in step. Chinese draws its Han from the system face, as the site does, and
  loses the Latin headline's negative tracking.
*/
const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;')

const WORDS = {
  en: {
    title: ['Files, links, magnets.', 'One player that gets them right.'],
    sub: 'A video player for Windows and macOS, built on mpv.',
    facts: ['Free and open source', 'GPL-3.0', 'no account, no telemetry'],
  },
  ru: {
    title: ['Файлы, ссылки, торренты.', 'Один плеер — и всё как надо.'],
    sub: 'Видеоплеер для Windows и macOS на движке mpv.',
    facts: ['Бесплатно и с открытым кодом', 'GPL-3.0', 'без аккаунта и телеметрии'],
  },
  zh: {
    title: ['文件、链接、磁力链接，', '一个播放器全部搞定。'],
    sub: '基于 mpv 的视频播放器，适用于 Windows 和 macOS。',
    facts: ['免费开源', 'GPL-3.0', '无需账号，没有遥测'],
  },
}
const LANGS = Object.keys(WORDS)

const card = (lang) => {
  const w = WORDS[lang]
  return `<!doctype html><meta charset="utf-8">
<style>
  @import url('https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600&display=swap');
  html, body { margin: 0; width: 1200px; height: 630px; }
  body {
    background: #08090c;
    color: #f2f4f8;
    font: 400 16px/1.5 Onest, ${lang === 'zh' ? '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", ' : ''}system-ui, sans-serif;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 88px;
    position: relative;
    overflow: hidden;
  }
  .glow {
    position: absolute; left: 50%; top: -420px; width: 1500px; height: 1000px;
    transform: translateX(-50%);
    background: radial-gradient(closest-side, rgba(99,102,241,.26), rgba(99,102,241,.06) 50%, transparent);
  }
  .row { display: flex; align-items: center; gap: 22px; position: relative; }
  .name { font-size: 40px; font-weight: 600; letter-spacing: -0.02em; }
  h1 {
    position: relative; margin: 40px 0 0; font-size: 58px; line-height: 1.08;
    font-weight: 600; letter-spacing: -0.035em; max-width: 18em;
  }
  p { position: relative; margin: 28px 0 0; font-size: 25px; color: #a1a7b3; max-width: 30em; }
  .facts { position: relative; margin-top: 46px; display: flex; gap: 14px; font-size: 21px; color: #7c828e; }
  .facts b { color: #f2f4f8; font-weight: 500; }
  i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; align-self: center; opacity: .6; }
</style>
<div class="glow"></div>
<div class="row">${MARK}<span class="name">Frame Player</span></div>
<h1>${w.title.map(escape).join('<br>')}</h1>
<p>${escape(w.sub)}</p>
<div class="facts"><b>${escape(w.facts[0])}</b><i></i>${escape(w.facts[1])}<i></i>${escape(w.facts[2])}</div>`
    .replace('</style>', lang === 'zh' ? 'h1, .kicker { letter-spacing: 0 !important; } h1 { line-height: 1.25; }</style>' : '</style>')
}

const icon = `<!doctype html><meta charset="utf-8">
<style>
  html, body { margin: 0; width: 180px; height: 180px; }
  body { background: #0b0d11; display: grid; place-items: center; }
  svg { width: 132px; height: 132px; }
</style>${MARK.replace('width="76" height="76"', '')}`

/*
  The version 2 beta's card (/v2), in that page's own dark and warm colors:
  its mark, its headline, and the sun the page draws on the screen of its hero —
  a still of the same shader, tools/v2-sun.jpg (drawn by tools/og-sun.mjs). One per language, as the page has: `og.png`,
  `og-ru.png`, `og-zh.png` under public/v2/ (V2.astro picks the page's). The
  words are a copy of the site's `v2` strings — the headline is
  `v2.hero.headline`, its two lines split at the `|` — keep them in step.
*/
const V2_WORDS = {
  en: {
    chip: 'beta',
    title: ['The same player,', 'every pixel new.'],
    sub: 'Rebuilt without the browser engine inside. Installs beside version&nbsp;1.',
    facts: ['Windows and macOS', 'Free and open source'],
  },
  ru: {
    chip: 'beta',
    title: ['Тот же плеер,', 'новый во всём.'],
    sub: 'Теперь без браузерного движка внутри. Ставится рядом с версией&nbsp;1.',
    facts: ['Windows и macOS', 'Бесплатно и с открытым кодом'],
  },
  zh: {
    chip: '测试版',
    title: ['同一款播放器，', '每个像素都是新的。'],
    sub: '内部不再有浏览器引擎。可与第 1 版并存安装。',
    facts: ['Windows 和 macOS', '免费开源'],
  },
}
/* The joke edition's card (/v2-alt, i18n/v2-alt.ts): the same drawing with that
   page's words, only in the languages that page has words of its own in —
   `og-alt-ru.png`. V2.astro uses it where the file exists. */
const V2_ALT_WORDS = {
  ru: {
    chip: 'beta',
    title: ['Тот же плеер,', 'но с понтами.'],
    sub: 'Нативный и поэтому не жрёт.<br>Бывшую версию бросать не надо.',
    facts: ['Windows и macOS', 'Бесплатно и с открытым кодом'],
  },
}
const V2_MARK = `<svg viewBox="0 0 24 24" width="64" height="64" aria-hidden="true">
  <defs><linearGradient id="f" x1="0" y1="3" x2="0" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f59a3e"/><stop offset="1" stop-color="#d4471f"/></linearGradient></defs>
  <path fill="none" stroke="url(#f)" stroke-width="2.4" stroke-linecap="round"
    d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"/>
  <path fill="#fff2dc" stroke="#fff2dc" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z"/>
</svg>`

const V2_SUN = `data:image/jpeg;base64,${(await readFile(process.env.V2_SUN ?? new URL('./v2-sun.jpg', import.meta.url))).toString('base64')}`

const v2card = (lang, w = V2_WORDS[lang]) => {
  return `<!doctype html><meta charset="utf-8">
<style>
  @import url('https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600&display=swap');
  html, body { margin: 0; width: 1200px; height: 630px; }
  body {
    background: #040407;
    color: #f2f4f8;
    font: 400 16px/1.5 Onest, ${lang === 'zh' ? '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", ' : ''}system-ui, sans-serif;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 88px;
    position: relative;
    overflow: hidden;
  }
  /* The sun rising past the right edge, and the room it lights. */
  .sun { position: absolute; left: 0; top: 0; width: 1200px; height: 630px; background: url(${V2_SUN}) 0 0 / 1200px 630px; }
  .row { display: flex; align-items: center; gap: 20px; position: relative; }
  .name { font-size: 38px; font-weight: 600; letter-spacing: -0.02em; }
  .chip { margin-left: 4px; padding: 4px 12px; border-radius: 99px; font-size: 20px; font-weight: 500; color: #ffd89a; background: rgba(245, 154, 62, .16); box-shadow: inset 0 0 0 1px rgba(245, 154, 62, .4); }
  h1 { position: relative; margin: 40px 0 0; font-size: 76px; line-height: 1.02; font-weight: 600; letter-spacing: -0.04em; }
  /* background-clip: text paints only inside the box, and at this line height
     the box ends above the descenders — the tail of the "y" was cut off. The
     padding lets them in; the negative margin keeps the layout where it was. */
  h1 span { display: block; padding-bottom: .16em; margin-bottom: -.16em; background: linear-gradient(180deg, #f2f4f8 10%, #ffad5e 125%); -webkit-background-clip: text; background-clip: text; color: transparent; }
  p { position: relative; margin: 28px 0 0; font-size: 25px; color: #a1a7b3; max-width: 22em; }
  .facts { position: relative; margin-top: 44px; display: flex; gap: 14px; font-size: 21px; color: #7c828e; }
  .facts b { color: #f2f4f8; font-weight: 500; }
  i { width: 5px; height: 5px; border-radius: 50%; background: #f59a3e; align-self: center; }
</style>
<div class="sun"></div>
<div class="row">${V2_MARK}<span class="name">Frame Player 2</span><span class="chip">${escape(w.chip)}</span></div>
<h1>${escape(w.title[0])}<span>${escape(w.title[1])}</span></h1>
<p>${w.sub}</p>
<div class="facts"><b>${escape(w.facts[0])}</b><i></i>${escape(w.facts[1])}</div>`
    .replace('</style>', lang === 'zh' ? 'h1 { letter-spacing: 0 !important; line-height: 1.25; }</style>' : '</style>')
}

const shot = async (html, out, size) => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-og-'))
  const file = join(dir, 'page.html')
  await writeFile(file, html)
  await run(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--virtual-time-budget=4000',
    `--window-size=${size}`,
    `--screenshot=${out}`,
    `file://${file}`,
  ])
  await rm(dir, { recursive: true, force: true })
  /* A palette of 256 colors: less than half the bytes. Quality 100, because at
     90 the indigo glow shows rings and speckles. */
  await writeFile(out, await sharp(await readFile(out)).png({ palette: true, quality: 100, effort: 10 }).toBuffer())
  console.log('wrote', out)
}

const only = process.argv[2]
if (only && only !== 'v2') throw new Error(`no card called ${only}`)

for (const lang of Object.keys(V2_WORDS)) {
  await shot(v2card(lang), new URL(`../public/v2/og${lang === 'en' ? '' : `-${lang}`}.png`, import.meta.url).pathname, '1200,630')
}
for (const [lang, w] of Object.entries(V2_ALT_WORDS)) {
  await shot(v2card(lang, w), new URL(`../public/v2/og-alt-${lang}.png`, import.meta.url).pathname, '1200,630')
}
if (only === 'v2') process.exit(0)

/* The site's own card: `og.png` in English, `og-ru.png` and `og-zh.png` beside
   it (Page.astro picks the page's language's). */
for (const lang of LANGS) {
  await shot(card(lang), new URL(`../public/og${lang === 'en' ? '' : `-${lang}`}.png`, import.meta.url).pathname, '1200,630')
}

/*
  A guide's card is the same card with the page's own kicker and headline, so a
  link to /cast-to-tv says what is behind it rather than repeating the home
  page. Read straight out of the frontmatter; only two plain fields are needed,
  and a YAML parser is not worth a dependency for them. `public/og/<id>.png`
  is what Article.astro looks for, with `/` in the id turned into `-` — a
  translation's id starts with its language (`ru/cast-to-tv` →
  `ru-cast-to-tv.png`), and so does its card's words.
*/
/* A value may be quoted, as YAML needs it to be when it holds ": ". */
const field = (text, name) => {
  const raw = text.match(new RegExp(`^${name}: (.+)$`, 'm'))?.[1].trim()
  return raw && /^(["']).*\1$/.test(raw) ? raw.slice(1, -1).replace(/\\"/g, '"') : raw
}
const pagesDir = new URL('../src/content/pages/', import.meta.url).pathname
const ogDir = new URL('../public/og/', import.meta.url).pathname
await mkdir(ogDir, { recursive: true })
for (const file of await readdir(pagesDir, { recursive: true })) {
  if (!file.endsWith('.mdx')) continue
  const text = await readFile(join(pagesDir, file), 'utf8')
  const heading = field(text, 'heading')
  const eyebrow = field(text, 'eyebrow')
  if (!heading || !eyebrow) throw new Error(`${file}: no heading or eyebrow in the frontmatter`)
  const first = file.split('/')[0]
  const page = card(LANGS.includes(first) ? first : 'en')
    .replace(/<h1>[\s\S]*?<\/h1>/, `<p class="kicker">${escape(eyebrow)}</p><h1>${escape(heading)}</h1>`)
    .replace('</style>', '.kicker { position: relative; margin: 44px 0 0; font-size: 20px; font-weight: 500; letter-spacing: .08em; text-transform: uppercase; color: #818cf8; } .kicker + h1 { margin-top: 14px; }</style>')
  await shot(page, join(ogDir, `${file.replace(/\.mdx$/, '').replaceAll('/', '-')}.png`), '1200,630')
}
await shot(icon, new URL('../public/apple-touch-icon.png', import.meta.url).pathname, '180,180')
