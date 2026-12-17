# Plugins for Frame Player 2

A plugin is a few Svelte 5 components and a `plugin.json`. It runs in an isolate with no page around it; what
it draws crosses to the player as data, and the player draws it with its own components. So a plugin has no
HTML and no styles, and looks like the player under every theme.

## The kit

The kit is not published to a registry yet: the examples use it from its folder in the player's repository,
`src-skathi/plugin-kit`. A plugin of your own, in a folder of its own, uses it as a `file:` dependency:

```bash
cd plugin-kit && bun install          # once: the kit needs its own node_modules, which a file: link does not bring
cd ../my-plugin && bun add -d file:../plugin-kit
```

It needs Node 22.2 or later. Svelte comes with the kit; your `tsconfig.json` extending the kit's (below) makes your
checker and the tags' types read the same copy.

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
([The API](api.md)): `examples/public-archive` has the two side by side.

## Running it in the player

```bash
npx fp-plugin dev
```

builds into `dist/plugin` at every change; in the player, Settings → Plugins, point it at that folder. It takes a new
build when the plugin is next switched on or the player starts. Every command: [The command](command.md).

Types, with `tsconfig.json` being `{ "extends": "@frameplayer/plugin/tsconfig.plugin.json", "include": ["src"] }`:

```bash
npx svelte-check --compiler-warnings element_invalid_self_closing_tag:ignore
```

(Svelte takes `<fp-spinner />` for an HTML tag left open. It is not, and the build does not warn of it.)

## The examples

The kit has two whole plugins, each with a pretend server to run it against. From the kit's own folder in the
player's repository:

```bash
cd src-skathi/plugin-kit
bun install
node examples/media-server/server.mjs      # a pretend server on 127.0.0.1:47811, name and password "guest"
node bin/fp-plugin.mjs build examples/media-server
node examples/public-archive/server.mjs    # 127.0.0.1:47812
node bin/fp-plugin.mjs build --dev examples/public-archive
```

Then point the player at `examples/<name>/dist/plugin` (Settings, Plugins).

## Where to go next

- [The manifest](manifest.md): `plugin.json`, the permissions, the words.
- [The tags](../REFERENCE.md): every tag, prop and event a plugin draws with.
- [The API](api.md): everything `@frameplayer/plugin` gives, with what it promises.
- [What the player does with it](player.md): the network, films, pictures, the limits.
- [What of Svelte works](svelte.md), and what the build refuses.
- [Publishing](publishing.md): the package, install links and the catalog.
- [For an agent](../AGENTS.md): what an AI agent may and may not do on an author's behalf.
