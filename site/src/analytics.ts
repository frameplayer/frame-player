/**
 * The site's page counter: Rybbit, reached through our own address.
 *
 * The script takes its event endpoint from its own `src`, cutting at
 * `/script.js`, so one prefix on this domain is all both sides need to agree
 * on: the page loads `/s/script.js`, the script posts to `/s/track`, and the
 * worker (`worker/index.ts`) forwards the two to Rybbit. That keeps a content
 * blocker's host list from deciding what gets counted, and costs the browser
 * no second connection — the page just arrived over this one.
 *
 * Seven events are counted beside the visits, all as `data-rybbit-event`
 * attributes in the markup, which the script reads on a click, so there is no
 * code of ours to keep: `download` with the installer's `platform` (`windows`,
 * `windows-arm64`, `macos`) and the `place` of the button (`nav`, `hero`,
 * `guide` for the block inside a guide, `final`), `download_v2` the same for version 2's beta page (`platform`:
 * `windows`, `windows-portable`, `macos`; `place`: `hero`, `final`, `get` for
 * the phone's line of links, `nav` and `guide` on a guide about version 2), `brew_copy`, `donate` with the service's `method` (`github`,
 * `patreon`, `tribute`, `cloudtips`, `crypto`) and its `place` on the support
 * page (`main`, `app` for Tribute's Telegram mini app, `alt`), `support`
 * for the links leading to that page (`place`: `hero`, `footer`),
 * `open_discord` for the links to the Discord server (`place`: `footer`), and
 * `open_github` for the star count and the requests for a star (`place`:
 * `nav`, `final`, `sky`, `download` for the one after a download). The download
 * links are on this domain, so the script's own outbound count never sees
 * them, and a button's captured text is a different one in every language.
 * The goals and funnels in Rybbit match these names: renaming one here empties
 * them.
 *
 * The site id is public by nature (it is in every page's markup), so it lives
 * here rather than in the build environment.
 */
export const RYBBIT_SITE_ID = 'd7cf4cb48ba8'

/** Where Rybbit itself answers. The worker's only upstream. */
export const RYBBIT_UPSTREAM = 'https://app.rybbit.io/api'

/** Our own prefix for it. `run_worker_first` in wrangler.jsonc names it too. */
export const ANALYTICS_PREFIX = '/s/'

export const ANALYTICS_SRC = `${ANALYTICS_PREFIX}script.js?siteId=${RYBBIT_SITE_ID}`
