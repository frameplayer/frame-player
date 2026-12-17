# Plugins for Frame Player 2

A plugin is a few Svelte 5 components and a `plugin.json`. It runs in an isolate with no page around it; what
it draws crosses to the player as data, and the player draws it with its own components. So a plugin has no
HTML and no styles, and looks like the player under every theme.

The documentation is in [docs/](docs/getting-started.md), and on the site at
[frameplayer.app/plugins/docs](https://frameplayer.app/plugins/docs) with a Markdown copy of every page for an agent:

- [Getting started](docs/getting-started.md): the kit, a first plugin, running it in the player, the examples.
- [The manifest](docs/manifest.md): `plugin.json`, the permissions, the words.
- [The tags](REFERENCE.md): every tag, prop and event a plugin draws with.
- [The API](docs/api.md): everything `@frameplayer/plugin` gives, with what it promises.
- [What the player does with it](docs/player.md): the network, films, pictures, the limits.
- [What of Svelte works](docs/svelte.md), and what the build refuses.
- [The command](docs/command.md): `fp-plugin dev`, `build`, `validate`, `pack`, `trace`.
- [Publishing](docs/publishing.md): the package, install links and the catalog.
- [For an agent](AGENTS.md): what an AI agent may and may not do on an author's behalf.

The kit is MIT ([LICENSE](LICENSE)): your plugin may have any licence; the player itself is GPL-3.0-or-later.
`harness/` builds the player's own components, so it is GPL as they are, and is not part of the kit.

## Working on the kit

The interface is defined in `app/src/lib/plugins/ui/schema.ts`. After a change there, or to the comments of
`types/index.d.ts`: `bun run generate`, which writes `REFERENCE.md` and `docs/api.md`.

A page of `docs/` is also a page of the site: `site/src/plugin-docs.ts` lists them, and a new page goes there too.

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
