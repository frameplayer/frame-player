import { readdir, writeFile } from 'node:fs/promises'
import type { AstroIntegration } from 'astro'
import { defineConfig } from 'astro/config'
import mdx from '@astrojs/mdx'
import { unified } from '@astrojs/markdown-remark'
import { DOWNLOAD_PATHS, RELEASES_PAGE, release } from './src/release'
import { DOWNLOAD_PATHS_V2, releaseV2, type V2File } from './src/release-v2'
import { DISCORD, DISCORD_INVITE } from './src/social.ts'
import { rehypePluginDocs } from './src/plugin-docs-rehype'
import { DOWNLOAD_TARGETS, type DownloadTargets } from './src/update-source'

/*
  One page, static output, no framework runtime. `SITE_ORIGIN` lets a preview
  build advertise its own address in the canonical link and the sitemap instead
  of the production one.
*/
const site = new URL(process.env.SITE_ORIGIN ?? 'https://frameplayer.app')

/** A preview build asks search engines to stay away: production is canonical. */
const preview = process.env.SITE_PREVIEW === '1'

/**
 * `_headers` is written after the build rather than kept in `public/`: the
 * noindex header belongs to preview builds only, and one file serving both
 * modes would have to be remembered by hand.
 */
function headers(): AstroIntegration {
  return {
    name: 'site-headers',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const lines = [
          '/*',
          '  X-Content-Type-Options: nosniff',
          '  Referrer-Policy: strict-origin-when-cross-origin',
          '  X-Frame-Options: DENY',
          // A page's address answers with Markdown too, when asked for it (README.md, "What an agent reads").
          '  Vary: Accept',
          ...(preview ? ['  X-Robots-Tag: noindex, nofollow'] : []),
          /*
            The player's YouTube wrapper is the one page meant to be framed —
            by the player, for a video in an announcement (src/pages/embed.astro).
            `!` detaches the DENY the rule above gave it, and frame-ancestors
            lets only the player's own origins frame it: `tauri://localhost`
            on macOS, `http(s)://tauri.localhost` in WebView2.
          */
          '/embed',
          '  ! X-Frame-Options',
          '  Content-Security-Policy: frame-ancestors tauri: tauri://localhost http://tauri.localhost https://tauri.localhost',
          '  X-Robots-Tag: noindex, nofollow',
          /*
            A Markdown twin at its own address is a second copy of the page as
            far as a search engine knows: it is linked from the page's head, so
            it gets crawled. `Link` names the page as the canonical one, which
            keeps the twin out of the index without hiding it from anybody. The
            home page's twin is the one whose name is not its address.
          */
          '/*.md',
          `  Link: <${site.origin}/:splat>; rel="canonical"`,
          '/index.md',
          '  ! Link',
          `  Link: <${site.origin}/>; rel="canonical"`,
          '/_astro/*',
          '  ! Vary',
          '  Cache-Control: public, max-age=31536000, immutable',
          /*
            Everything under /gen carries a hash of the bytes that made it, so a
            year is safe: a changed picture is a different name rather than a
            stale file somebody has to invalidate. /img is what is left of the
            hand-placed set, which does not.
          */
          '/gen/*',
          '  ! Vary',
          '  Cache-Control: public, max-age=31536000, immutable',
          '/img/*',
          '  ! Vary',
          '  Cache-Control: public, max-age=604800',
        ]
        await writeFile(new URL('_headers', dir), `${lines.join('\n')}\n`)
      },
    },
  }
}

/**
 * Pages without a Markdown twin. The rule that sends a request for
 * `text/markdown` to the twin is kept outside this repository and leaves out
 * these, the 404 pages aside. A page missing from here would answer such a
 * request with a 404: give a new page a twin, or add it both here and to the
 * rule.
 */
const WITHOUT_TWIN = [
  '404', 'ru/404', 'zh/404', 'embed', 'support', 'ru/support', 'zh/support', 'ru/updates', 'zh/updates',
  'v2', 'ru/v2', 'zh/v2', 'v2-alt', 'ru/v2-alt', 'zh/v2-alt',
]

/** Fails the build on a page with neither a twin nor a line in {@link WITHOUT_TWIN}. */
function twins(): AstroIntegration {
  return {
    name: 'site-twins',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const files = new Set((await readdir(dir, { recursive: true })).map((file) => file.replaceAll('\\', '/')))
        const lone = [...files]
          .filter((file) => file.endsWith('.html'))
          .map((file) => file.slice(0, -'.html'.length))
          .filter((page) => !files.has(`${page}.md`) && !WITHOUT_TWIN.includes(page))
        if (lone.length > 0) throw new Error(`no Markdown twin, and not in WITHOUT_TWIN (astro.config.ts): ${lone.join(', ')}`)
      },
    },
  }
}

/**
 * Addresses that stay put across releases, for everywhere a link outlives a
 * build: a catalog listing, an article, a forum post. The files themselves
 * carry the version in their names and old versions are pruned from the
 * bucket, so a direct link dies with the next release. These redirect to
 * whatever `release()` resolved — the same targets as the buttons, fallback
 * to the GitHub release page included — and the release workflow rebuilds the
 * site, which is what moves them on.
 *
 * `_redirects` holds the GitHub targets, which is what an unknown country gets
 * and what the assets answer with if the worker ever passes a download on.
 * The worker itself answers `/download/*` (worker/index.ts), choosing between
 * those and the bucket's copies by country, from `DOWNLOAD_TARGETS` written
 * beside them.
 */
function downloads(): AstroIntegration {
  return {
    name: 'site-downloads',
    hooks: {
      // `_redirects` is read by Cloudflare alone, so the dev server answers this one itself.
      'astro:server:setup': ({ server }) => {
        server.middlewares.use(DISCORD, (_, res) => {
          res.writeHead(302, { location: DISCORD_INVITE }).end()
        })
      },
      'astro:build:done': async ({ dir }) => {
        const { windows, windowsArm, macos, bucket } = await release()
        const github: Record<string, string> = {
          [DOWNLOAD_PATHS.windows]: windows,
          [DOWNLOAD_PATHS.windowsArm]: windowsArm ?? RELEASES_PAGE,
          [DOWNLOAD_PATHS.macos]: macos,
          '/download/mac': macos,
        }
        const inBucket: Record<string, string> = {}
        if (bucket?.windows) inBucket[DOWNLOAD_PATHS.windows] = bucket.windows
        if (bucket?.windowsArm) inBucket[DOWNLOAD_PATHS.windowsArm] = bucket.windowsArm
        if (bucket?.macos) inBucket[DOWNLOAD_PATHS.macos] = inBucket['/download/mac'] = bucket.macos
        // Version 2's beta beside them, by the same rules (release-v2.ts).
        const v2 = await releaseV2()
        for (const kind of Object.keys(DOWNLOAD_PATHS_V2) as V2File[]) {
          github[DOWNLOAD_PATHS_V2[kind]] = v2.github[kind]
          const copy = v2.bucket[kind]
          if (copy) inBucket[DOWNLOAD_PATHS_V2[kind]] = copy
        }
        const targets: DownloadTargets = { github, bucket: inBucket }
        await writeFile(new URL(DOWNLOAD_TARGETS.slice(1), dir), `${JSON.stringify(targets, null, 2)}\n`)
        const lines = [
          `${DOWNLOAD_PATHS.windows} ${windows} 302`,
          // Written even for a release with no ARM64 build, so the address a
          // link was given never 404s: it then lands on the release page.
          `${DOWNLOAD_PATHS.windowsArm} ${windowsArm ?? RELEASES_PAGE} 302`,
          `${DOWNLOAD_PATHS.macos} ${macos} 302`,
          `/download/mac ${macos} 302`,
          `${DISCORD} ${DISCORD_INVITE} 302`,
          ...(Object.keys(DOWNLOAD_PATHS_V2) as V2File[]).map((k) => `${DOWNLOAD_PATHS_V2[k]} ${v2.github[k]} 302`),
        ]
        await writeFile(new URL('_redirects', dir), `${lines.join('\n')}\n`)
      },
    },
  }
}

export default defineConfig({
  output: 'static',
  devToolbar: { enabled: false },
  site: site.origin,
  /*
    One address per page, without a trailing slash: `/torrent-streaming`, never
    also `/torrent-streaming/`. Built as `torrent-streaming.html`, which Workers
    static assets serve at the bare path and redirect the slashed one to — so
    the canonical link, the sitemap and what the server answers all agree.
  */
  trailingSlash: 'never',
  integrations: [mdx(), headers(), twins(), downloads()],
  markdown: {
    /*
      The plugin documentation is the kit's Markdown, written for the repository; this makes its links and tables
      fit the site, and leaves every other page alone (src/plugin-docs-rehype.ts). It is a rehype plugin, so the
      pages go through unified rather than Astro's default processor, which runs none.
    */
    processor: unified({ rehypePlugins: [rehypePluginDocs] }),
    /*
      Code in both themes: the colors of each are carried as variables and prose.css picks the set the page is
      in, so a reader who switches the theme does not keep a dark block on a white page.
    */
    shikiConfig: { themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false },
  },
  /*
    The stylesheet is one page's worth and compresses to a few kilobytes; a
    separate request for it only delays the first paint.
  */
  build: { inlineStylesheets: 'always', format: 'file' },
  /*
    Scoped styles through :where() add no specificity, so a component overrides
    a shared primitive by source order rather than by an attribute selector
    silently outranking its neighbors.
  */
  scopedStyleStrategy: 'where',
})
