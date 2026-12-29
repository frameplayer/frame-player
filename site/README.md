# The landing page

The landing page and the guides behind it, built with Astro and served by
Cloudflare Workers static assets. No framework runtime, no third-party hosts: the
home page is 92 KB of HTML with the stylesheet inlined — 24.6 KB over the wire —
plus 2.3 KB of JavaScript for the theme switch, the header and the scene
animations.

```bash
bun install
bun run dev        # http://localhost:4321
bun run build      # → dist/
bun run typecheck  # astro check
bun run shaders    # rebuild the v2 sun's shaders
bun run og         # re-render public/og.png and the touch icon (needs Chrome)
```

Deployment is [`.github/workflows/site.yml`](../.github/workflows/site.yml):
every push to `main` that touches `site/` builds and deploys, a pull request
that changes `site/` gets its own preview address. It needs the repository secrets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. After a deploy it submits
the sitemap to Search Console, keyless, as the account in the repository
variables `GSC_SERVICE_ACCOUNT` and `GSC_WIF_PROVIDER` (a Full user of the
property, set up by the private SEO repository); without them the step is
skipped.

## Download links that outlive a release

`/download/windows` and `/download/macos` (`/download/mac` too) redirect (302) to the
current installer. They are what goes into catalog listings, articles and
anything else that is not rebuilt with the site — and what the page's own
buttons link to, so a link copied off them lasts too (except under
`bun run dev`, which does not serve `_redirects`). The redirect points at the
file on the version's GitHub Release (`/releases/download/v<version>/…`, which
hands over the file, never the release page), not at the update bucket: the
redirect itself is a few hundred bytes and gets through networks that cut long
transfers from the site's host, the file then comes from GitHub. The build
checks each of those files (a one-byte ranged request, redirects followed)
rather than trusting the version in the manifest, and a file the release does
not have — a release that never finished, a restored older manifest — falls
back to the same file in the bucket, then to the release page. The files
carry the version in their names, so a direct link names one version and goes
stale at the next release. `astro.config.ts` writes them into `_redirects` from the
same `release()` the buttons use, and the release workflow rebuilds the site,
which is what moves them on.

### Which host a download comes from

Outside the networks that cut it, the update bucket is the faster host — 19–36
MB/s measured, against GitHub's 4–29 MB/s with stalls — so the choice is made
per visitor, by country, in one place: `src/update-source.ts`.
`GITHUB_FIRST_COUNTRIES` (today `RU`) get the GitHub Release; every other
country gets the bucket; an unknown country (none, `XX`, `T1`) and every
request that came by the mirror get GitHub, which is what everybody got before
and works everywhere. Three things decide through `firstSource()`:

- **`/download/*`** — the build also resolves each file in the bucket (kept
  only when it answers) and writes both sets to `/download-targets.json`; the
  worker answers `/download/*` itself from that file, a 302 with
  `cache-control: no-store`. `_redirects` keeps the GitHub targets, which is
  what the assets answer if the worker ever passes a download on.
- **`/api/update-source`** — `{"first":"github"}` or `{"first":"bucket"}`,
  `no-store`: what the v2 player asks before it downloads an update. The shape
  is a contract with the player; change it in both or not at all.
- **`updates.frameplayer.app/latest.json`** — the v1 updater's manifest, which
  every installed copy reads. `updates/` is a worker routed to that one
  address: it reads the object from that same host (a same-zone subrequest,
  which reaches the bucket, not the worker) and, for a bucket-first country,
  rewrites each platform's `url` from the release to the same file there —
  only for files a `HEAD` finds (remembered per manifest). No R2 binding, so
  no second bucket name can drift from the one the release uploads to. The
  signatures are over the files, so they verify either way. The answer is
  `no-store`, since no header a cache could key on carries the country; a
  non-200 from the bucket passes through as it came, and if the worker throws
  it passes the request on unchanged. `release.yml` is unaffected:
  `check-version` reads only `.version` through it, the upload and the "never
  backwards" check go to the bucket through the S3 API, past it.

`site.yml` deploys `updates/` after the site. Rolling it back is its own
operation — a site-only rollback leaves it in place: set the repository variable
`UPDATES_BY_COUNTRY` to `off` and run the site workflow on `main` (Actions →
Site → Run workflow, or `gh workflow run site.yml --ref main`; a pull request's
run deploys nothing, so rerunning one does not roll back), and the worker passes
the manifest through untouched (GitHub links for everyone, as before). Deleting
its route in the dashboard works at once but does not last — the next deploy
puts the route back. `bun run
test` (Node's own runner) holds the choice and the rewrite.

`/download/windows-arm64` is the Windows on ARM installer. It is linked only
when `latest.json` has a `windows-aarch64` key — a release without that build
gets no link, and the address itself falls back to the release page. Windows on
ARM reports x64 in its user agent, so the Windows buttons stay x64 in the HTML
and the head script (`components/Head.astro`) swaps their address to `data-arm` only when
Chromium's `getHighEntropyValues(['architecture'])` answers `arm`: the text
does not change, so the late answer moves nothing. Firefox does not answer at
all, which is why the "Windows on ARM" link always stands in the download
facts beside the buttons.

### Version 2's beta

The beta page (`/v2`) links to `/download/v2/windows`, `/download/v2/windows-portable`
and `/download/v2/macos`, answered by the same worker and `_redirects` from the same
`/download-targets.json`. `src/release-v2.ts` resolves them at build time from
`UPDATES_V2_ORIGIN` (the `R2_PUBLIC_URL_V2` variable): the newest version in the
Velopack feed (`win-x64/releases.win-x64-stable.json`) names the files on its GitHub
release (checked, falling back to the release's page, then to the releases list),
and the bucket's copies are the stable names `release-v2.yml` uploads uncached
(`win-x64/FramePlayer2-win-Setup.exe`, `…-Portable.zip`, `osx-arm64/Frame Player 2.dmg`),
so a bucket-first visitor gets the newest beta even before the site is rebuilt. Without the
feed every link goes to the releases list. `/releases/latest` is version 2's, so version 1's
fallback (`RELEASES_PAGE` in `src/release.ts`) is a search of the list for its own releases. `release-v2.yml` asks the site to rebuild at its end, as `release.yml` does.
Clicks are counted as `download_v2` (`src/analytics.ts`), apart from version 1's `download`.

`/discord` redirects to the Discord invitation, from `src/social.ts`, which also holds the
author's accounts. Link to that address, never to the invitation: released players and the
READMEs outlive a change of it.

## Which system the mocks draw

Every mock is a window, and a window has its system's chrome: the Mac's traffic
lights with the name and mark on the right, or the player's Windows bar — mark
and name on the left, its own minimize / fullscreen / close in the corner
(`mocks/Caption.astro`, after `TopBar.svelte`). The same goes for the pointer
and, in the mini player's desktop, the Dock against the taskbar. Both drawings
are in the HTML, marked `.os-mac` and `.os-win`; the head script in `Head.astro`
sets `data-os` before the first paint and base.css hides the other one, so
nothing swaps in view. Without JS, or on anything that is neither, the Mac
drawing stands. The pointing hand is the Mac's in both.

## The installation count

The hero's "870+ installs" is live: the player reports its first launch once
(`src-tauri/src/install_count.rs`), and `POST /api/install` hands that to the
counter worker in `installs/` (a Durable Object, reached only through the
`INSTALLS` service binding). The page itself is a file and knows none of it:
`src/scripts/installs.ts` asks `GET /api/installs`, counts up to the answer, and
asks again every 20 seconds while the line is on the screen and the tab in
front, rolling the digits that changed. One isolate trusts a count for 10
seconds. Until the first answer a bar holds the number's place. What is under
the bar is the count at the time of the build (`installsAtBuild`, read from the
production site), which is also what a reader without scripts sees, and everybody
when the counter does not answer within 2.5 seconds. `site.yml` deploys the
counter before the site; locally both run in one session with
`wrangler dev -c wrangler.jsonc -c installs/wrangler.jsonc`.

## The GitHub stars

Both headers, the home page's last screen and version 2's arch of stars show the
repository's star count. The build asks GitHub (`starsAtBuild`, with the
workflow's token), and `src/scripts/stars.ts` replaces that number with
`GET /api/stars`, which the worker asks GitHub for at most once an hour; when it
has no answer the build's number stays. The arch (`v2/SkySection.astro`) draws one
mark per star. After the first click on an installer a line asks for a star,
once per browser (`StarAsk.astro`, brought by either header).

## Reports from the player

Version 2's "Report a problem" sends what the viewer read in its dialog —
their words, an optional email, and for a problem the issue report the player
redacted itself — as gzip-compressed JSON to `POST /api/feedback`, which
`worker/index.ts` hands to the worker in `feedback/` (reached only through the
`FEEDBACK` service binding, as the counter is). It checks the shape and the
sizes, counts the sender against a daily limit by a salted hash it throws
away with the day, keeps the body in the R2 bucket `frame-player-feedback`,
an index row (no text a viewer wrote) in the D1 database of the same name, and
the email in a table of its own, and answers with a short id the viewer can
quote. Nothing is published. `site.yml` applies `feedback/migrations` and
deploys the worker before the site. To read them, with your own wrangler
login: `bun run feedback list`, `bun run feedback get <id>`,
`bun run feedback state <id> closed` (which also deletes the email),
`bun run feedback delete <id>`. A body is text anyone could have sent.

The owner is told of each by a Telegram bot (`feedback/notice.ts`): the kind,
the version, the system, the id and the first 1000 characters of the viewer's
words, never the email or the report, at most 50 a day. The bot's token and the
chat are the worker's secrets `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, set by
`site.yml` from the repository's; without them nobody is told and nothing else
changes.

## Frame Player 2's daily activity

The v2 player reports at most once in a UTC day it was used, unless its viewer
turned that off: `POST /api/activity`, which `worker/index.ts` hands to the
worker in `activity/` (the `ACTIVITY` service binding). The report has the day,
the system, the version, a bucket for how long ago the player was installed and
whether it is the first of the week and of the month — no identifier, so
monthly active players are the sum of a month's "first of the month" answers.
The D1 database `frame-player-activity` keeps sums per day, system, version and
age, never a report. To read them, with your own wrangler login:
`bun run activity`, `bun run activity versions`, `bun run activity ages`.

The same worker takes the v2 player's crash reports: `POST /api/crash`
(`activity/crash.ts`, `src-skathi/src/crash.rs`), at most 20 a day from an
address and 500 from everybody. None is stored here; one of the known shape goes
to Sentry with the DSN in the worker's secret `SENTRY_DSN`, which `site.yml` sets
from the repository's secret of that name. Unset, the worker answers 503 and the
players keep their reports.

**The first pull request that binds a new worker here has no preview**: its
binding names a worker that is deployed only from `main`.

## The mirror

Some networks cut every connection to Cloudflare, outright or after the first
few kilobytes. For them the site, the relay and the metadata proxy each have a
mirror: a proxy that forwards to Cloudflare **under the original name**, so the
worker sees `frameplayer.app` as its host either way and every link,
redirect and canonical header it builds from the request stays the site's own.
What it cannot see is the visitor: to Cloudflare, everybody who came by the
mirror is the mirror's one address. So the mirror names the visitor in
`X-Frame-Player-Visitor-IP` and proves it is the mirror with
`X-Frame-Player-Mirror-Key`, and `visitorAddress()` in `worker/index.ts`
believes the first only when the second matches the worker secret
`MIRROR_KEY` (`wrangler secret put MIRROR_KEY`, on `frame-player-site`).
Unset, both headers are ignored and the count, the report limit and the page
counter go by `cf-connecting-ip` as before. Neither header reaches Rybbit.

## Languages

The site is written in English, Russian and Simplified Chinese. English is at
the root and every other language is the same address under its prefix —
`/ru`, `/ru/updates`, `/zh/torrent-streaming` — with the slug left in English,
so the alternates of a page are arithmetic rather than a table
(`src/i18n/locales.ts`).

```bash
SITE_LOCALES=en,ru,zh bun run dev     # every language, the unwritten ones in English
SITE_LOCALES=en,ru,zh bun run build
```

A production build writes the languages in `PUBLISHED` (`src/i18n/locales.ts`)
and nothing else; `SITE_LOCALES` is how a language is worked on before it is
out. A published language must be complete — the build stops and lists what a
dictionary lacks, a list of the wrong length or a string whose `{placeholders}`
differ from the English — and an unpublished one borrows English string by
string, with one line in the build log saying how much. A build with one
language prints nothing of the rest: no switch, no hint, no hreflang.

Every word the templates print is in `src/i18n/en.ts`, which defines the shape;
`ru.ts` and `zh.ts` are typed against it. A template reads its page's language
from the address — `const { lang, s, href } = useLocale(Astro)` — and prints a
string through `<T s={…} />`, which renders the little markup a string may
carry (`**bold**`, `*italic*`, `` `mono` ``, `{sep}` and `{placeholders}`, see
the head of en.ts). `href` is how a link stays in the reader's language: an
English address becomes this language's one when the page exists here, and
stays English when it does not. The strings inside the mocks are the
application's own interface, and say what the player says in that language
(`src/lib/i18n/` at the root of the repository).

What a page in another language carries:

- `<html lang>`, the canonical address of its own, an `hreflang` link for every
  language it exists in plus `x-default` (English), `og:locale` and its
  alternates; the sitemap names the same set per address (`xhtml:link`).
- The switch in the header and the footer (`Langs.astro`): the same page in
  each language, or that language's home page where the page is not written.
- The hint (`LangHint.astro`, `scripts/lang.ts`): one line at the foot of the
  screen, in the reader's language, when the browser asks for a language the
  page also exists in. Nothing redirects by `Accept-Language` — that would send
  a crawler, which asks in English, away from every other language, and leave a
  reader who wanted this page no way to keep it. Following the switch or
  closing the hint is a choice (`fp-lang`), and the hint is not shown again.
- Its own 404: Cloudflare answers a missing address with the nearest
  `404.html` up the tree, so `/ru/anything` is answered by `/ru/404`.

Each language downloads only its own faces. Every `@font-face` carries a
`unicode-range`, and a browser fetches a face only for characters it has to
draw — so Onest's and JetBrains Mono's Cyrillic, and the Cyrillic cut of the
mocks' Rubik (`rubik-player-cyrillic.woff2`, ~10 KB), reach the Russian pages
and nothing else. Chinese ships no font at all: its Han characters come from
the system (PingFang SC, Microsoft YaHei, Noto Sans CJK — the stack is
`:root:lang(zh)` in `base.css`), with Chinese quotes and the ellipsis taken
from the same face through `local()`, as the application does. The preload in
`components/Head.astro` follows the language too. A new string in a mock is checked
against the ranges in `player.css`; a character outside them falls back to
Onest rather than to a missing glyph.

Chinese headings break only after their punctuation (`word-break: keep-all`),
so a heading is written in phrases short enough to fit; they lose the Latin
headings' negative tracking and get a looser line height. The breakpoints that
depend on the length of words — the header's links, the facts lines — were
measured with all three languages in place, and a new language is measured
again with its own.

A guide in another language is a file of its own: the English page's path
under the language's folder — `src/content/pages/ru/compare/vlc.mdx` is
`/ru/compare/vlc` — with one import level more and one field more,
`translated`, the English page's `updated` date it was made from. Every list of
pages (the footer, "Read next", the sitemap, llms.txt, the structured data)
comes from `src/i18n/pages.ts`, which gives a reader the page in their language
where it is written and the English one where it is not, and the switch, the
hreflang links and `href()` learn of a translation by its file existing. The
build checks every translation (`check` in pages.ts):

- it has an English page, and says which text of it it is (`translated`);
- its links stay in its language — a link to a page that exists in this
  language must be that page's address (`/ru/cast-to-tv`, `/ru` for the home
  page), and a link under the prefix must lead to a page that exists;
- when the English page is revised after the date in `translated`, the build
  lists the translation as behind. It still goes out — a page a few sentences
  behind is better than none — but nobody has to find that out by reading.

So revising an English guide is: change it, bump its `updated`, and then
either bring each translation level and set its `translated` to the new date,
or leave it listed as behind until someone does.

The mocks are pictures of the player, so their labels are the player's: the
strings under `mock` in the dictionaries are held to the application's own
(`src/lib/i18n/`) in every language by `src/i18n/app.ts`, which fails
the build on a difference. A new label in a mock that the player also shows
gets a line in its `MOCK_STRINGS`; the Site workflow runs on a change to the
application's dictionaries for that reason.

The link card is per language too: `bun run og` draws `og.png`, `og-ru.png`,
`og-zh.png` and a card per guide in each (`og/ru-cast-to-tv.png`), with the
card's few words in a table at the top of `tools/og.mjs`.

`/updates` exists in every language, but the release notes are written once,
in English, by the release: the page around them is translated and the notes
are marked `lang="en"`. Its Markdown twin and its feed stay English only.
`/llms.txt` has a twin per language (`/ru/llms.txt`), listing the guides in it.

## Guide pages

Everything beyond the home page — a page per feature, the comparisons, the
guides — is one MDX file in `src/content/pages/`, and the file's place there is
its address: `compare/iina.mdx` is `/compare/iina`. They are reference pages, not
posts: `updated` is the day a page was last checked against the player, and it
is what the sitemap reports.

A new page is the file and nothing else. The frontmatter is checked by
`src/content.config.ts` (title, description, heading, lede, eyebrow, the short
name used in links, `related`, `faq`); `[...slug].astro` renders it in
`layouts/Article.astro`, which adds the breadcrumbs, the questions, "Read next",
the download block and the structured data; `/guides` and the sitemap list it
by themselves. A `related` entry that names no page fails the build.

`/guides` (`views/Guides.astro`, `src/guides.ts`) lists every page by topic: the
English page's `topic`, one of `src/topics.ts`, without which the build fails.
The footer names only the system pages and the main features and leads there for
the rest. `v2: true`, in every language of a page, marks it as one about version 2:
its header and closing block then hand out the beta.

What a page can put in its text, from `src/components/prose/`:

| Component | What it is |
|---|---|
| `<Mock kind>` | One of the home page's own mocks, from `src/components/mocks/` — the same components the sections use. `torrent`, `cast`, `room`, `subs` and `picture` are the sections' own; `playing`, `preview` and `audio` are the hero's player window (`PlayerMock`) showing one thing each: a torrent's readout, a hover preview, the audio menu. `upscale` is the picture panel's upscaling row stepped through its modes (`UpscaleMock`); `mini` is a whole desktop with the mini player dragged to its edges (`MiniMock`). A guide shows the player as a mock, never as a screenshot, so every picture of it on the site is the same drawing |
| `<Note>` | An aside with an accent rule |
| `<Try only? v2?>` | What the player does about the page's problem, with its download buttons; `only` keeps one system's, `v2` hands out version 2's beta |
| `<PieceMap>` | The torrent piece diagram |

Markdown tables get readable column widths and scroll sideways when that is wider than the column, with a fade on the side that has more and a thin bar under it (`scripts/pan.ts`, the same arrangement as the architecture figure on risen.dev). Anything wider
than the 720px text column takes `wide`, up to 1040px. After adding a page, run
`bun run og` for its link card (`public/og/<id>.png`; without one the page uses
the site's), and `bun run audit` against it with `AUDIT_URL`.

## Updates

`/updates` lists every release, newest first, and the home page shows the last
three as cards (`components/Updates.astro`). Both read the `releases` collection,
which is `changelog/*.md` at the root of the repository — the files
`bun run set-version` writes out of the changesets, and the same ones the GitHub
release takes its notes from (see `scripts/changelog.mjs`). The site writes none
of it. Only releases `latest.json` says are out are shown (`src/releases.ts`),
because the commit that bumps the version rebuilds the site well before its
installers exist. Beside the page are its Markdown twin (`/updates.md`) and an
Atom feed of the last twenty (`/updates.xml`). A push that edits `changelog/`
redeploys the site, so a note corrected after its release is corrected here too.

## Plugin documentation

`/plugins/docs` is the documentation for plugin authors, and it is not written for the site: its pages are the
kit's own Markdown files (`src-skathi/plugin-kit/docs/*.md`, `REFERENCE.md`, `AGENTS.md`) and the catalog's
policy (`plugins/README.md`), read where they are as `changelog/` is. The same text is what GitHub shows in the
repository and what the package carries, so there is no copy to fall behind. `src/plugin-docs.ts` says which file
is which page, with each page's place in the sidebar and its description; a new page is a file there and a line
here. The files carry no frontmatter, so they read on GitHub as they always did.

Astro renders them like any Markdown, and `src/plugin-docs-rehype.ts` fits them to the site, for those files
only: a relative link goes to the page it names or to the file on GitHub (resolved from the file's own address
there, so `../../issues/new` still opens an issue), the `# title` gives way to the layout's, and a table scrolls in
its own box. `layouts/Docs.astro` is the page: a sidebar with a search over every page's titles and headings
(`/` to reach it), "Ask the docs" under it (Cmd+K or Ctrl+K: Tolkly's box, which answers from these pages and is
fetched in the background once the page is idle, `src/scripts/docs-ask.ts`), the headings of the page on the right,
"Previous" and "Next", a copy button on every block of code, "Copy page" (the Markdown twin) and a menu to read it as
Markdown or open it in an assistant. It is in
English only, as the kit is, so its chrome is in `plugin-docs.ts` rather than in the dictionaries.

It wears version 2's frame (`styles/v2-frame.css`: the dark tokens, the floating nav, the footer) and none of
the landing page's sheets: `Docs.astro` is its own document around `components/Head.astro` rather than a
`Page.astro`, which keeps the player's mocks and the home page's sections out of every page of it. Following the
sidebar is an ordinary page load that the browser hides: the pages prefetch each other while the pointer rests on
a link (speculation rules), and a cross-document view transition crossfades the article while the nav and the
sidebar stand still. The prefetch is Chromium's, the transition Chromium's and Safari's; elsewhere it is the same
load, unhidden.

For an agent, each page has its twin at its address plus `.md`, `/plugins/docs/llms-full.txt` is all of them in
one file, `/llms.txt` lists them in every language, and `/.well-known/agent-skills/index.json` offers the kit's
`AGENTS.md` as an agent skill (`src/agent-skill.ts`). The Site workflow runs on a change to any of those files.
Content collections are cached in `.astro/`: after a change to the rehype plugin, `rm -rf .astro` before
`bun run dev`.

## What an agent reads

Every guide is also built as Markdown, at its own address plus `.md`
(`src/pages/[...slug].md.ts` with `src/markdown.ts`): the MDX body with the
imports dropped and its components turned into the text they stand for,
under the heading, the lede, the source address and the date the page was last
checked. `/llms.txt` is the index of those — the llms.txt convention, generated
like the sitemap, so a new page appears in it by existing.

The same address answers with either. A URL rewrite rule of the zone turns a
page's path into its twin's (`/` into `/index.md`, any other page into itself
plus `.md`) when `Accept` names `text/markdown`, before the request reaches the
site, and both go out with `Vary: Accept`. That is Cloudflare's "Markdown for
Agents" without its plan: the Markdown is built with the site rather than
converted at the edge, so what an agent reads is the page's own source. The rule
is kept with the owner's infrastructure, not here, so a preview and a local run
serve the twins at their own addresses only. It leaves out the pages that have no
twin, and the build fails on a page that has none and is not in `WITHOUT_TWIN`
(`astro.config.ts`): a new one goes into both lists or gets a twin. A twin goes
out with `Link: <page>; rel="canonical"`, because the page's head links to it
and without that header a search engine finds a second copy of every page.

No page runs a worker. `run_worker_first` in `wrangler.jsonc` names the only
addresses that do — `/api/*`, `/s/*`, `/download/*` — so over the account's limit
for workers the site still opens, with the installation count of its last build.

`worker/index.ts` is the page counter's address. Visits are counted by
[Rybbit](https://rybbit.com) — no cookies, nothing written to the device — and
the script and its events go through `/s/*` on this domain rather than to
Rybbit's host: `src/analytics.ts` holds the site id, `Analytics.astro` puts the
tag in production builds only (not `dev`, not a pull request's preview), and
the worker forwards a closed list of three endpoints with the click ids cut out
of the query and the referrer cut to its origin. The site's settings in Rybbit
need **First-Party Proxy** switched on, or every visitor is counted from the
worker's address.

Clicks are counted as events, through `data-rybbit-event` attributes:
`download` (with the `platform` of the installer and the `place` of the button: `nav`, `hero`, `guide`, `final`),
`download_v2` (the same for the beta: its page, and `nav`, `guide` and `final` on a guide about version 2), `open_v2` (the home page's ways to
that page: `hero`, `banner`, `footer`), `open_discord` (the links to `/discord`), `open_github` (the star count and the requests
for a star: `nav`, `final`, `sky`, `download`) and `brew_copy`. The goals and funnels in Rybbit match these names and values,
so a new download button carries the same attributes, and renaming one means
changing them there too — `src/analytics.ts` says why they exist.

```bash
curl -H 'Accept: text/markdown' https://frameplayer.app/torrent-streaming
curl https://frameplayer.app/torrent-streaming.md   # the same bytes
curl https://frameplayer.app/llms.txt
```

After a deploy the workflow tells IndexNow (Bing, Yandex and others) which pages
changed: the ones whose `lastmod` differs from the sitemap that was live before
it (`tools/indexnow.ts`; the key is the text file in `public/`, public by
design). So a page's date is what gets it read again: a guide's `updated`, and
`V2_UPDATED` in `src/v2-md.ts` for `/v2`.

Titles are capped at 70 characters and descriptions at 170 by the collection
schema, because past that a search result, a link preview and a quote all cut
them somewhere nobody chose. Structured data is one `@graph` per page (`WebSite`,
`SoftwareApplication` with the release date from `latest.json`, and on a guide a
`TechArticle` with `datePublished`/`dateModified` plus its breadcrumbs and
questions), so what a page says about itself and what it says about the player
are one record rather than three.

Addresses have no trailing slash and no extension: the build writes
`torrent-streaming.html` (`build.format: 'file'`), Workers serve it at
`/torrent-streaming`, and the canonical link says the same.

## How it is put together

| Path | What is there |
|---|---|
| `src/styles/` | The stylesheet, split by subject and imported in cascade order by the layout: tokens → base → chrome → player → mocks → sections → prose → narrow → motion. Order is load-bearing; `narrow.css` overrides what comes before it |
| `src/content/pages/` | The guide pages, one MDX file each — see above |
| `src/i18n/` | The languages: which there are and which are out (`locales.ts`, pure — the worker imports it), the dictionaries (`en.ts` defines the keys), and `useLocale`/`rich`/`T.astro` — see "Languages" above |
| `src/views/` | The home page, `/updates` and the 404, each drawn once for every language: `src/pages/index.astro` and `src/pages/[lang]/index.astro` are both one line that renders `Home.astro`, and so on |
| `src/views/V2.astro`, `src/components/v2/`, `src/scripts/v2/` | Version 2's landing page, `/v2`: dark only; its joke edition (`/v2-alt`) is out of the index. Its mocks' labels are version 2's own, held to a table of them in `src/i18n/app-v2.ts` |
| `src/views/Plugins.astro`, `src/views/Plugin.astro`, `src/plugins.ts` | The plugin catalog, `/plugins` and `/plugins/<id>`, in version 2's look: one page per `plugins/<id>.json` at the root of the repository, and an empty catalog while that folder is missing. Permissions are named in the words of the player's consent sheet (`src/i18n/app-v2.ts`); the Markdown twins are `src/plugins-md.ts` |
| `src/views/PluginGo.astro`, `src/plugin-open.ts`, `src/scripts/plugin-open.ts` | `/plugins/<id>/install`, the address for a README or a chat, where a `frameplayer2://` link is not kept: opens the player by itself (once, in sight, not on a phone), and stays with the same link as a button, the download and the plugin's page. `noindex` |
| `src/views/PluginFrom.astro`, `src/plugin-from.ts`, `src/scripts/plugin-from.ts`, `src/plugin-blocked.json` | `/plugins/install#<owner>/<repository>`, the same for a plugin outside the catalog. Shows the repository and nothing else its author wrote, says nobody checked it, and opens the player at a press only. The repository is in the fragment, so the server never learns it; `plugin-blocked.json` takes one (or `owner/*`) off the page. `noindex` |
| `src/views/NotFound.astro` | Every missing address: the path the reader asked for, drawn as a file the player failed to open, over a test card. `noindex`, no canonical |
| `src/components/` | One file per section; `mocks/` holds the interface mocks the sections and the guides share — the player window, the title bar every other window carries, and one per section, `prose/` what a guide can use in its text. Each mock is the application's own surface rebuilt in HTML — the control row, the cast panel and the start screen carry the measurements and the glyphs from `src/lib/components/` rather than a screenshot |
| `src/scripts/` | `theme.ts` (system/light/dark, two switches, one state), `lang.ts` (the language choice and the hint), `nav.ts` (the header's backdrop, driven by an observer on a 1 px marker rather than a scroll handler), `motion.ts` (`--p` from 0 to 1 per scene, once, when the section is properly in view) |
| `assets/img/` | One source per frame, committed and **never published**. They are the final frames, not stand-ins for screenshots — see below |
| `public/gen/` | What `bun run images` makes from them: three formats, a handful of widths, hashed names. Generated locally and **committed** — CI never encodes |
| `scripts/images.mjs` | The generator, and the width ladders it uses |
| `tools/og.mjs` | Renders the link card, and one per guide page from its frontmatter, with the local browser. Run by hand when the design changes or a page is added; the result is committed |
| `tools/audit.mjs` | `bun run audit` — axe-core against a running `bun run preview`, in both themes, in a real browser. The file says which two ways a headless check of this page lies |

## The frames

`assets/img/*.jpg` are the frames inside the mocks. Two are photographs from
NASA and are public domain; the other eight, and the four `poster-*.jpg`, were
generated for this page and belong to the project. Nothing here needs a credit
line, and nothing here is share-alike — no frame drags a license onto the page
around it.

Nothing in that directory is published. [`scripts/images.mjs`](scripts/images.mjs)
(`bun run images`, and in front of `dev`) writes AVIF, WebP and JPEG into
`public/gen`, and a manifest that
[`Frame.astro`](src/components/Frame.astro) reads at build time. The widths come
from the page itself: the script finds every `<Frame>` that uses a
picture, reads the `sizes` of its slot, and tops the ladder at twice the widest
CSS width it is drawn at (three times on a phone, when that is wider). Each AVIF
is checked against its WebP and re-encoded lower until it is the smaller one,
since it is what the `<picture>` offers first, and the run ends with a table of
every file's size. Two consequences worth knowing. The output names carry a hash of the bytes that
produced them, so `/gen/*` is served with a year's cache and a changed picture
is a different file rather than a stale one; and the hash is also the cache, so
a rebuild re-encodes only what changed. Measured on the whole page at 1440px:
**56 KB** of AVIF against 406 KB of JPEG before.

Both the files and the manifest are **committed**, because a clean encode is
minutes of AVIF and the Site workflow gives up at ten. So a changed picture, a
new `<Frame>` or a changed slot means `bun run images` and a commit of
`public/gen` and `src/img-manifest.json` with it. `typecheck` and `build` run
the script with `--check`, which encodes nothing and fails — locally and in CI —
if a file is missing, a stale one is left, or the manifest is not the one the
sources produce.

`Frame` takes a `slot` rather than a `sizes` string — the seven slots and the
measurements behind them are in that file. A new picture is a file in
`assets/img`, its intermediate rungs in `scripts/images.mjs`, and a
`<Frame name=… slot=… />` — the top rung follows from the slot.

Replacing the set is one directory and no code — keep the file names, or change
them where each component references one. What the mocks depend on is only
this: each hover preview and the frame under it are two moments of the **same**
film, the two machines in "watch together" cut between three moments of another
one, and the start screen shows four **different** films.

## The sun as a film

The live star below needs WebGPU and a GPU that keeps up with it. Everywhere
else [`film.ts`](src/scripts/v2/film.ts) draws pictures of the same star into
the same canvases, so the lens and the seek preview work as they do over the
star. [`stage.ts`](src/scripts/v2/stage.ts) chooses (`sunIn`):

| Where | The hero | The set-up demo | The footer |
|---|---|---|---|
| A phone (`PHONE` in [`src/phone.ts`](src/phone.ts)), a tablet | film | film | picture |
| No WebGPU, or it failed | film | film | picture |
| The star leaves full resolution (step 3 or 4) in the hero | the star | film | picture |
| The star is over its budget at the last step for five checks in a row | film | film | picture |
| The processor draws the page ([`software.ts`](src/scripts/v2/software.ts)) | the still | picture | picture |

A browser does not tell how fast its GPU is, only its maker and family, and an
integrated one can share both with a fast card. So nothing is guessed from a
name: the star's own frame times decide. `/v2?sun=film` shows the page as a
browser without WebGPU gets it.

- **The pictures** (`src/assets/sun/`) are `setup.avif` and `footer.avif` for an
  upright place, `setup-wide.avif` and
  `footer-wide.avif` for the rest: 43 to 106 KB. They are placed by the star's
  own framing: on a screen narrower than the frame its sides are cut. They are
  drawn at the screen's full density and encoded finely enough to keep the
  granules of the surface.
- **The hero's film** starts on a frame the hero shows before it. On a phone that is
  its own still (`v2-sun-phone`, the `phone` picture of its `<Frame>`) and
  `film-av1.mp4` where AV1 is decoded in hardware, else `film-h264.mp4`: about
  160 KB each. Elsewhere it is the star's still and `film-wide-*.mp4`, about
  505 KB each, in as many pixels as the live star draws at most.
- **The set-up demo's film** starts on the demo's picture, at half the star's
  pace as the live one there: `setup-film-*.mp4` for an upright window (399 KB
  in AV1, 439 in H.264), `setup-film-wide.mp4` for a wide one (1.8 MB). The
  disc is so large there that a smaller file visibly loses the fine net of
  its surface, which is the first thing an encoder drops.
- **The footer has no film.** It is the largest of the three and the calmest,
  and a film of a bearable size is softer than its picture.

**The page never waits for the film.** The opening runs on the frame, and on a
plain gradient if the frame itself is late. The film is asked for once the page
has loaded and its sun is within half a screen, is fetched whole at low
priority, and fades in when it is ready and the opening is over. The frame
stays if the film takes over ten seconds, the network is 2G, data saving or
reduced motion is on, or the browser refuses to play a muted film (Low Power
Mode).

**The loop.** The star's motion repeats exactly every 4 seconds (6 in all but
a phone's hero); the file is 0.6 s longer and its last 18 frames are its first 18 over again. Starting it
again would show as a tick, since an encoded film's first frame is crisper
than its last: 5 times the usual change between neighboring frames. Two
copies therefore take turns, one fading in over the other on the same
movement, which brings it to 1.2.

**Making it again.** The film is `star.slang` at quality step 0 in the hero's
framing from second 25, with the eruptions off, no rotation, and every moving
noise drawn as two copies one period apart, one handing over to the other.
Rendered at 1920x1080, scaled to 768x432, 30 frames a second, one key frame:
SVT-AV1 preset 2, crf 40, 10-bit, and x264 veryslow, crf 30. The wide film is
rendered at 2560x1440 and scaled to 1280x720: preset 4, crf 42, and crf 31. The
set-up demo's are in its own framing, half a turn round: the upright one at
1080x1952, scaled to 540x976, preset 5, crf 42, and crf 32; the wide one at
1280x720 unscaled, as scaling thins the net's lines, x264 crf 26 with
`aq-mode=3:aq-strength=1.2:psy-rd=1.2,0.3:deadzone-inter=6:deadzone-intra=6`.
Its pictures are their first frames, larger. All are tagged
with the sRGB transfer, as with BT.709 Apple's decoder shows them lighter than
the frame. The pictures are the star's own stills (second 25) at step 0.

## The star on the version 2 page

The hero, set-up demo and footer share a live sun. Its source is
[`src/shaders/star.slang`](src/shaders/star.slang), adapted from the
[Skathi shader collection at `420898d`](https://github.com/argon-chat/skathi-shader-collections/blob/420898d/src/shaders/star.slang)
(MIT, Copyright (c) 2026 Argon Inc.). It includes the landing page's
palette, ignition, halo, visibility culling and adjustable quality settings.

**Building the shaders.** `dev`, `build` and `typecheck` run `bun run shaders`.
Run it again after editing the Slang file while the dev server is running.
The pinned `@skathi-native/cli` supplies the imports and resolves redslangc.
On first use it downloads the platform release, verifies its SHA-256 and
caches it. Set `SK_REDSLANGC` to an existing executable to override that
choice, or `SK_HOST_OFFLINE=1` to require a local compiler.

[`tools/star-shaders.ts`](tools/star-shaders.ts) builds two WGSL modules from
the same Slang source and checks that their entry points, bindings and
uniform layouts agree. The mixed-precision variant uses `half` for the
weights of simplex noise and some color products. Positions, time, field
derivatives and ray integration retain full precision.
The generated modules in `src/scripts/v2/generated/` are ignored by Git.

**Selecting a renderer.** [`star-mount.ts`](src/scripts/v2/star-mount.ts)
checks for a secure context, an adapter with the required features, a device
and a WebGPU canvas before fetching WGSL. The current shader needs only core
WebGPU capabilities, including filterable and blendable `rgba16float` targets.
Devices with `shader-f16` load the mixed-precision module. Other devices
and devices that fail to compile that variant load the `f32` module.
All three canvases share the device and nine base pipelines.

**HDR output.** When `(dynamic-range: high)` matches, WebGPU builds one
additional display pipeline on demand. The canvas uses it only if
`getConfiguration()` confirms `rgba16float` and `extended` tone mapping.
The shader uses scene luminance to lift highlights above SDR white, with
up to 4× gain in linear light. The canvas stays in sRGB. Moving the window
between displays can switch the final pass without restarting the animation.
An HDR canvas makes the browser compose the whole page in HDR, which the
star's own timing does not see. Every sun therefore starts in SDR. A median
of at most half the GPU budget, at full resolution within a sun's first
90 frames, moves all of them to HDR; a still (reduced motion) does so at
once. When any sun later has to step down to a reduced resolution (step 3 or
4 below), all of them return to SDR until the page is loaded again.
Browsers without extended output keep the SDR transform.

If WebGPU is unavailable, shader creation fails or the device is lost, the
page shows the film and the pictures (above). A canvas already bound to WebGPU
is replaced, so that they can be drawn into it. There was a WebGL 2 version of
the star until December 2026: building its shaders held the page for up to half
a second at a time, and it came a second or more after the WebGPU one.

**Not holding the page.** On a first visit the shaders are built while the
page is already being read, so nothing may wait for them in one go. WebGPU
builds its pipelines asynchronously. The lens asks for its program's status only once it is built, and the
bar stays frosted until then. Where the browser renders on the processor
(a fallback adapter, WARP, SwiftShader; [`software.ts`](src/scripts/v2/software.ts))
neither the star, the film nor the lens starts, and the stills stand in.

**Frame cost and quality.** Each canvas adapts independently. The animated
footer starts at step 3 when GPU timing is available, while only the faint
upper sky is visible. Other canvases start at step 1. The steps in
[`star.ts`](src/scripts/v2/star.ts) preserve the fine surface noise and
eruptions throughout. The footer targets one pixel per device pixel up to
three megapixels. The percentages below apply after that cap.

| Step | Width and height | Strands per region | Corona samples |
|---|---|---|---|
| 0 | 100% | 96 | 20 |
| 1 | 100% | 96 | 12 |
| 2 | 100% | 64 | 10 |
| 3 | 85% | 48 | 8 |
| 4 | 72% | 32 | 6 |

The CPU computes the axes and strength of the twelve active regions once
per frame. The two samples nearest the tangent
point define the fine magnetic loops. The disc pass evaluates those at
the full drawing-buffer resolution. The remaining samples contribute
to the diffuse corona at a lower resolution. All layers update each frame.

A displayed frame is measured with `timestamp-query` where there is one, and
read asynchronously. The GPU budget is 10 ms per frame.
A median over budget across three samples lowers quality. A median under
30% of the budget allows an increase, with a 15-second cooldown after a
decrease. WebGPU keeps at most two frames in flight per canvas.

[`sun-loop.ts`](src/scripts/v2/sun-loop.ts) also watches for repeated late
frames, including on devices without timers. Five checks in a row over the
budget at step 4 take the star away for the film or the picture.

On the canvas, `data-level` shows the step and `data-probe` shows the last
GPU median in milliseconds when available. `data-kind` says what is drawn
(`star`, `film` or `picture`). On the star, `data-precision` identifies the loaded variant
(`f16` or `f32`) and `data-range` shows the configured output (`hdr` or `sdr`).

Each place sets its star's speed and where it starts (`SunOptions` in
`sun.ts`): `pace` is the star's clock against the wall's (two thirds in the
hero, half in the set-up demo and the footer), `turn` the rotation it begins
from, which in the demo keeps a white-hot region from lying under the time and
the volume.

All three stars target 30 frames per second at every quality level.
Animation stops off screen and in a hidden tab. With
`prefers-reduced-motion`, each canvas draws a still.
