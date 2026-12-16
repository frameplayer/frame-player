# Plugins for Frame Player 2

A plugin is a few Svelte 5 components and a `plugin.json`. It runs in an isolate with no page around it; what
it draws crosses to the player as data, and the player draws it with its own components. So a plugin has no
HTML and no styles, and looks like the player under every theme.

The kit is not published to a registry yet: the examples use it from this folder. A plugin of your own, in a folder
of its own, uses it as a `file:` dependency:

```bash
cd plugin-kit && bun install          # once: the kit needs its own node_modules, which a file: link does not bring
cd ../my-plugin && bun add -d file:../plugin-kit
```

It needs Node 22.2 or later. Svelte comes with the kit; your `tsconfig.json` extending the kit's (below) makes your
checker and the tags' types read the same copy.

The kit is MIT ([LICENSE](LICENSE)): your plugin may have any licence; the player itself is GPL-3.0-or-later.
`fp-plugin build` writes the notices of what it puts into `main.js` (the kit, Svelte) at that file's end: leave them
there. `harness/` builds the player's own components, so it is GPL as they are, and is not part of the kit.

## A plugin

```
plugin.json
locales/en.json            the words, ru.json and zh.json beside it
src/plugin.ts              optional: films, playback, the settings
src/sections/<id>.svelte   one for each section, when there is no plugin.ts
```

```json
{
  "id": "example.archive", "name": "Archive", "version": "1.0.0", "api": 1,
  "hosts": ["archive.example.com"],
  "permissions": [{ "name": "net" }, { "name": "player.open" }],
  "sections": [{ "id": "films", "title": "Films" }]
}
```

```svelte
<script lang="ts">
  import { player, t } from '@frameplayer/plugin';
  const films = fetch('https://archive.example.com/films.json').then((r) => r.json());
</script>

{#await films}
  <fp-spinner />
{:then list}
  <fp-grid label={t('films')}>
    {#each list as film (film.id)}
      <fp-card title={film.title} image={film.poster}
        onpress={() => player.open({ key: film.id, url: film.url, title: film.title })} />
    {/each}
  </fp-grid>
{/await}
```

`glyph`, optional, is the plugin's mark beside its name: the path data (`d`) of a line drawing in a 24 by 24 box,
beginning with `M`, up to 2048 characters, drawn with the player's stroke and no fill.

`hosts` are public names, `*.` before one for what is under it; a name under `.example`, `.local` and the like is
refused, as `http://` is outside `fp-plugin dev`. The manifest above and this component are built by `test/guide.test.mjs`.

A film played this way stands in the viewer's history, and is played again from there only by `open` of `src/plugin.ts`
(below): `examples/public-archive` has the two side by side.

Every tag, prop and event: [REFERENCE.md](REFERENCE.md). Everything `@frameplayer/plugin` gives, with what it
promises: [types/index.d.ts](types/index.d.ts). `examples/` has two whole plugins.

## What the player does with it

- **The network.** `fetch` reaches the manifest's `hosts` and the addresses the viewer allowed (`requestOrigin`, with
  `"userHosts": true`), redirects included. A plugin that may reach nothing has no `fetch` at all: look at `app.origins` before
  you call a server of the viewer's, they can take the address back in the settings.
- **A server at home** is reached by its digits (`http://192.168.1.20:8420`) or by a name a DNS server answers for. When
  the viewer allows a name, they see the addresses of their network it leads to, and it may lead there alone: if it leads
  to another one later, its requests fail (the log says so) until `requestOrigin` is called again from a press and the
  viewer agrees to the new address. A name only the home network answers for (`.local`, `.lan`, a bare name) is refused.
- **`requestOrigin` starts the plugin again** when the viewer agrees, and never answers in the old one. Keep what you were
  about to do in `storage` before you ask, and do it in `start()` when `app.granted` is the address: a sign-in form that
  waits for the call to answer waits forever.
- **A certificate of the viewer's own server.** An `https` server they allowed whose certificate the system does not trust
  (one they made themselves) fails as any refused connection; the player asks the viewer at their next press in the plugin
  whether to accept that certificate. When they do, the plugin starts again and the server is held to that certificate
  alone, its films and pictures too; a different one is asked about again. A server named in `hosts` is always held to
  the system's trust.
- **A page in the browser** (`app.openExternal`, permission `browser`): a sign-in, a code to enter on a site. `https`
  only, in answer to the viewer's press, at most 3 a minute; the player says which server it opened.
- **Every answer is read or let go of**: `await answer.body?.cancel()` when its status was enough. The ones left unread are
  kept and count against the plugin's memory.
- **Pictures** are fetched by the player, from the same addresses, with the cookies of the plugin's own `fetch` and with no
  header of yours: a key goes into the query or a cookie. PNG, JPEG, GIF, WebP, AVIF; no SVG; up to 8 MiB, 8192 px a side and
  33 megapixels.
- **A film** plays from an address the plugin may reach, and so does everything its playlist names. `headers` go with
  each request. A value cannot end in a backslash, nor hold a control character. `subtitles` (files your server keeps
  beside it), `chapters` (for a stream without its own) and `skip` (the opening and the credits) feed the player's
  subtitle menu, chapter list and Skip button. A film from a server with an accepted certificate gets no cookie marked
  `Secure`: send a key in `headers` or the address.
- **What the player plays as it is** (`player.capabilities()`, with `player.open`): video and audio codecs, containers,
  segmented streams, HDR kinds, subtitle formats and the largest picture, by FFmpeg's names, so that a media server
  can send the file itself rather than a transcode. It is the same on every machine (what the player's decoders take,
  never the computer's graphics or screen), and it is asked without a press.
- **A code to type elsewhere** (`<fp-code>`): a sign-in or pairing code, shown large with the player's own Copy button.
  The player copies it when the viewer presses that button; a plugin never reaches the clipboard itself.
- **A rating on a card** goes in one place: `corner` over the picture, where it is compared across a grid or a list.
  `marks` then carry what the corner and the tick do not say (a genre, "new", the quality), and a film seen to the end
  is `watched`, not a mark as well:

  ```svelte
  <fp-card title={film.title} image={film.poster} corner={film.rating.toFixed(1)} cornertone={film.rating >= 7 ? 'ok' : 'normal'}
    marks={[{ text: film.genre, tone: 'muted' }]} watched={film.seen} />
  ```
- **What the plugin hears of it** (`playback`): `started`, `progress`, `paused`, `resumed`, `track` when the viewer
  picks one, `ended` when it played to its end, and `stopped` once for every opening, after `ended` too. `failed` when the
  stream did not begin within 30 seconds. An answer is waited for as any call; `stopped` for 1.5 seconds when the player
  is quitting, and a late one does not count against the plugin.
- **The address of a film is never kept.** The history has `key` and `source`; when the viewer chooses the film there, `open`
  is called and the film it *returns* is played. It may return nothing, and the player says the film could not be opened.
- **An optional permission starts off**: the viewer may switch it on as they install or update the plugin (a switch on
  its line of the sheet) or later in the settings, and take it back at any time. Until they allow it, a call of `storage`,
  `secrets`, `toast`, `player` or `catalog` is a rejected promise and everything else of the plugin works: catch it. Without
  `net` there is no `fetch`. `image` cannot be optional: without it `skathi:image` is not there to import.
- **Stopped for silence.** Code that runs for 2 seconds without a pause, more than 3000 messages in a second, or
  calls left unanswered for 30 seconds three times in a row end the plugin; what it drew says why. It is also stopped
  after five minutes without anything on screen or playing: keep what must last in `storage`.

The settings have the plugin's log, with what was refused and why.

## The command

| | |
|---|---|
| `fp-plugin dev` | builds into `dist/plugin` at every change of `plugin.json`, `locales/`, `src/` or what that imports from elsewhere, which the player takes when the plugin is next switched on or the player starts; `localhost` hosts are allowed |
| `fp-plugin build` | the same, once |
| `fp-plugin validate` | says what is wrong, writes nothing |
| `fp-plugin pack` | `<id>-<version>.fpplugin`, the file a viewer installs. The same sources give the same bytes |
| `fp-plugin trace < error.txt` | an error from the player's log, in the lines of your own files |

The player writes an error as `plugin:7561:39`, a place in `main.js`. `trace` needs the `main.js.map` of the
same build, and the map is never in the package.

Types, with `tsconfig.json` being `{ "extends": "@frameplayer/plugin/tsconfig.plugin.json", "include": ["src"] }`:

```bash
npx svelte-check --compiler-warnings element_invalid_self_closing_tag:ignore
```

(Svelte takes `<fp-spinner />` for an HTML tag left open. It is not, and the build does not warn of it.)

## What of Svelte works

Each line is a test in `test/svelte-features.test.mjs`.

| Works | |
|---|---|
| Runes | `$state` (also deep, in lists and objects given to a prop), `$derived`, `$effect`, `$props`, `$bindable` |
| Blocks | `{#if}`, `{#each}` keyed or not and with `{:else}`, `{#key}`, `{#await}`, `{#snippet}`, `{@render}`, `{@const}` |
| Components | children, snippets, context, `bind:` between your own components, a component in a variable, `<svelte:element>`, `<svelte:boundary>`, a spread |
| Modules | stores, classes with `$state` fields, `.svelte.ts`, TypeScript, `onMount`, `tick` |

| Refused by the build | Instead |
|---|---|
| `bind:` on a tag, `bind:this` | `value={text} oninput={(e) => (text = e.value)}` |
| `transition:`, `in:`, `out:`, `animate:` | nothing: the player moves things itself |
| `use:`, `{@attach}` | nothing: there is no element |
| `<svelte:window>`, `<svelte:document>`, `<svelte:body>`, `<svelte:head>` | nothing: there is no page |
| `{@html}`, HTML tags | the `fp-` tags; the message names the nearest |
| `<style>`, `class`, `style` | the props of the tag: `tone`, `size`, `gap` |
| `on:press`, `onclick` | `onpress` |
| `export let` | `$props()` |
| Node's modules | `fetch`, `storage` |

What the build cannot see, a tag or a prop worked out while running, is left out by the player and counted.

Two things differ from a page:

- **A field's text belongs to the player.** The viewer's typing is never held up by the plugin. `oninput` comes
  with the newest text, so a slow handler misses the steps between, never the end. Setting `value` to something
  else (clearing it, changing its case) works. Do it in the handler itself. After an `await` the viewer may have typed on,
  and the player cannot tell a late answer from a new one: keep `e.value` at once, and set the answer only when the
  text is still the one you asked about.
- **An error outside a `<svelte:boundary>` while drawing ends that page**, and the player offers to start it again. An
  error in a handler is written to the log and changes nothing.

## Publishing

A release of a plugin is a tag in its repository and the package as an asset of that release, made by `fp-plugin pack`
from the tagged commit and nothing else: the same sources give the same bytes, and that is what lets anyone check that
the package is the source. `pack` prints the hash of the package's files, `sha256:<64 hex digits>`; the player shows the
same hash on its consent sheet. When the plugin has dependencies, keep a `package-lock.json` beside `package.json`: the catalog rebuilds a
release with `npm ci` from that file, and a `bun.lock` or `pnpm-lock.yaml` alone does not pass its check.

A viewer installs a package three ways:

- **The file.** Double-click a `.fpplugin`, drop it on the player, or Settings → Plugins → Install a plugin.
- **A link** with its hash, for a page of your own:
  `frameplayer2://plugin/install?url=<https address of the .fpplugin>&hash=sha256:<hex>` (both values URL-encoded).
  The link only asks: the player downloads nothing until the viewer agrees, then only over HTTPS, at most 16 MiB, from
  public addresses, and installs nothing whose files do not have that hash. The sheet says the plugin was not reviewed.
- **The catalog**, at frameplayer.app/plugins, whose button is `frameplayer2://plugin/install?catalog=<id>`.

Every way refuses a version lower than the one installed (the viewer removes the plugin to go back), a link refuses to
replace a plugin running from a developer's folder, and every new plugin starts switched off (an update keeps the
switch it had).

## The catalog

The catalog lists plugins a person has reviewed, each pinned to one release by its hash. What may be listed, and the
steps, are in [plugins/README.md](../../plugins/README.md) at the root of the repository; in short: an issue "List a
plugin" first, and once a maintainer approves it, a pull request that adds `plugins/<id>.json` and names the issue as
`Listing: #<number>`. A check downloads your package, rebuilds it from the tagged commit with this kit and compares the
hashes, and a person reads the code.

The catalog's link shows your plugin's card before anything is downloaded: its name and description (in every language
of `locales/`, through `manifest.name` and `manifest.description`), `author` and `glyph` from `plugin.json`, the
category, and your GitHub picture. They are read from the package into the entry by
`node plugins/tools/check.mjs --fill plugins/<id>.json`, and the check holds the entry to them.

**A new version is listed by hand.** Make the release as above, change the entry's `package`, `tag` and `commit`, run
`check.mjs --fill` for the rest, and open a pull request from one of the logins under its `maintainers`. Nothing opens that pull request for you, on purpose: every update is read by a person
before viewers get it. Until it is merged, the catalog installs the version listed now.

## The examples

```bash
bun install
node examples/media-server/server.mjs      # a pretend server on 127.0.0.1:47811, name and password "guest"
node bin/fp-plugin.mjs build examples/media-server
node examples/public-archive/server.mjs    # 127.0.0.1:47812
node bin/fp-plugin.mjs build --dev examples/public-archive
```

Then point the player at `examples/<name>/dist/plugin` (Settings, Plugins).

## Working on the kit

The interface is defined in `app/src/lib/plugins/ui/schema.ts`. After a change there: `bun run generate`.

```bash
bun run test                  # the kit: Svelte's features, the package, trace
node scripts/record.mjs       # the streams that the page's tests replay
```

### The harness

`harness/` (GPL-3.0-or-later, never published) is a Skathi app with nothing in it but one plugin, for measuring the two sides without the player. It
borrows the page's packages and public folder by two links that are not tracked:

```bash
cd harness && ln -s ../../app/node_modules node_modules && ln -s ../../app/public public
node_modules/.bin/sk build . --no-sign
```

It shows nothing by itself. A test driver calls `__H__.run(folder, level, target, locale)` in it, `folder` being an
`http://localhost` address of a built plugin and `level` `vm` or `process`; `__H__` also counts the
batches, the errors and the calls the plugin made. Use `sk build`, not `sk dev`: the dev server does not apply the styles of
components outside the app's folder.
