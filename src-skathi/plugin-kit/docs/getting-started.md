# Plugins for Frame Player 2

A plugin is a few Svelte 5 components and a `plugin.json`. It runs in an isolate with no page around it; what
it draws crosses to the player as data, and the player draws it with its own components. So a plugin has no
HTML and no styles, and looks like the player under every theme.

## The kit

The kit is `@frameplayer/plugin` on npm, and it runs on [Bun](https://bun.sh) 1.4 or later: nothing else is needed,
Node included. A new plugin, in a folder of its own, with the kit installed:

```bash
bun create @frameplayer/plugin
cd frameplayer-plugin-archive     # the folder you named
bun run dev
```

It asks for the plugin's name, its folder, its author, its id (which never changes), a sentence about it and where
its films come from, and its repository on GitHub (which may wait), shows the answers and writes the files once you agree. Each question has an option
([The command](command.md)), and with a folder and `--yes` it asks nothing. How to name the folder and the rest:
[Publishing](publishing.md#names).

The films come from one of two places, and the new plugin is written for the one you choose: **a site**, whose host
stands in `plugin.json`, or **the viewer's own server** (`--server`), such as a media server at home. The second asks
the viewer for the address and an access key, keeps the key in the system's keychain, and reads the films once they
allow the address; `src/server.ts` has the requests to replace with your server's.

The folder also gets a README written for viewers, with an install button under the title, and
`.github/workflows/release.yml`, which makes a release when you push a tag: the button works from the first one
([Publishing](publishing.md#a-release)).

The kit's versions are betas for now, and `bun create` makes the plugin with the newest of them. To add the kit to a
folder you already have: `bun add -d @frameplayer/plugin@beta`.

Svelte comes with the kit; your `tsconfig.json` extending the kit's (below) makes your checker and the tags' types
read the same copy.

The kit is MIT ([LICENSE](../LICENSE)): your plugin may have any licence; the player itself is GPL-3.0-or-later.
`fp-plugin build` writes the notices of what it puts into `main.js` (the kit, Svelte) at that file's end: leave them
there.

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

The manifest above and this component are built by `test/guide.test.mjs`. Every field of `plugin.json`, the
permissions and the locale files: [The manifest](manifest.md).

A film played this way stands in the viewer's history, and is played again from there only by `open` of `src/plugin.ts`
([The API](api.md)). In a whole plugin:
[`src/state/playing.ts`](https://github.com/frameplayer/frameplayer-plugin-jellyfin/blob/main/src/state/playing.ts) of
Jellyfin Client.

## Running it in the player

```bash
bun run dev
```

(`fp-plugin dev`) builds into `dist/dev` at every change. In the player, switch on Settings → Plugins → **Developer
mode**, once: the player then picks up every `bun run dev` on this computer, asks once whether to run the plugin from
its folder, and loads each new build by itself. A section that is open is drawn again by the new code in the same
place; what the plugin keeps (its stores, its secrets) stays. A plugin you switch off stays off until you switch it on.

What `bun run dev` builds is a copy of its own: its id is yours with `.dev` after it, and its name and its sections'
titles end in "(Dev)". So it runs beside the released plugin you have installed, and each has its own settings, sign-in
and permissions. `bun run build` and `fp-plugin pack` keep your id and name. `bun run dev --same-id` does too, and builds
into `dist/plugin`: for a plugin the player already runs from that folder. The player refuses it while the released one is
installed.

Without developer mode, Settings → Plugins → "Choose a folder…" and `dist/dev` do the same once: that folder is
read again when the plugin is next switched on or the player starts. Every command: [The command](command.md).

Types, with `tsconfig.json` being `{ "extends": "@frameplayer/plugin/tsconfig.plugin.json", "include": ["src"] }`
(a new plugin has it):

```bash
bun run check
```

(`fp-plugin check`, which is svelte-check as the kit has it, told that `<fp-spinner />` is not an HTML tag left open.)

## A whole plugin to read

[Jellyfin Client](https://github.com/frameplayer/frameplayer-plugin-jellyfin) is our own plugin, for the viewer's own
Jellyfin server, and its source is open (MIT). It has what a plugin of some size comes to: a sign-in with the token in
the system's keychain, pages with a way back, search, settings, series and the queue, what is told to the server about
playback, three languages, and tests against a pretend server.

## Where to go next

- [The manifest](manifest.md): `plugin.json`, the permissions, the words.
- [The tags](../REFERENCE.md): every tag, prop and event a plugin draws with.
- [The API](api.md): everything `@frameplayer/plugin` gives, with what it promises.
- [What the player does with it](player.md): the network, films, pictures, the limits.
- [What of Svelte works](svelte.md), and what the build refuses.
- [Publishing](publishing.md): the package, install links and the catalog.
- [For an agent](../AGENTS.md): what an AI agent may and may not do on an author's behalf.
- [Working on the kit](contributing.md), for a change to the kit itself.
