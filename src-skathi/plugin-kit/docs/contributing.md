# Working on the kit

For somebody who changes the kit itself: a tag, the API, the `fp-plugin` command, these pages. To write a plugin you
need none of it: [Getting started](getting-started.md) makes one from a template, with the kit from npm.

The kit lives in the player's repository, in `src-skathi/plugin-kit`, and runs there on [Bun](https://bun.sh):

```bash
git clone https://github.com/frameplayer/frame-player.git
cd frame-player/src-skathi/plugin-kit
bun install
bun run test
```

In this folder the command is `bun bin/fp-plugin.mjs`: the same `fp-plugin` an author has, run from its source.

## The test plugins

`test/plugins/` has two small plugins that the tests build and press through, each with a pretend server. They are for
trying a change to the kit, not for copying: a plugin to learn from is
[Jellyfin Client](https://github.com/frameplayer/frameplayer-plugin-jellyfin).

| Plugin | What it covers | Its server |
|---|---|---|
| `media-server` | an address the viewer gives, a sign-in, secrets, the settings, series, what is told about playback, a film's variants in both track menus | `localhost:47811`, name and password `guest` |
| `public-archive` | a host named in `plugin.json`, a search, pages of a long grid | `localhost:47812` |

To see one in the player, start its server with a film of yours, which is what every title then plays:

```bash
bun test/plugins/media-server/server.mjs 47811 film.mp4
```

(a second film after it is the version with subtitles in the picture),

and in a second terminal build the plugin at every change, with Settings → Plugins → Developer mode switched on in the
player:

```bash
bun bin/fp-plugin.mjs dev test/plugins/media-server
```

Something new in the kit is used in one of the two, and its test is in `test/plugins.test.mjs`. `test/hostile/` is a
third plugin, which does what no plugin should; its README says when to run it.

## What is generated

- The tags are defined in `src-skathi/app/src/lib/plugins/ui/schema.ts`, and the API in `types/index.d.ts` with its
  comments. After a change to either, `bun run generate` writes [The tags](../REFERENCE.md) and [The API](api.md).
- `bun scripts/record.mjs` records again what real components send to the player, which the player's own tests replay.
  Run it after a change to the renderer or the format, and read the difference.
- `template/` is what `fp-plugin create` writes.
- A page of `docs/` is also a page of the site: `site/src/plugin-docs.ts` lists them.

## Sending the change

A pull request to `main`, with a changeset in `.changeset-v2/` that names `"@frameplayer/plugin"`
([how to write one](../../../.changeset-v2/README.md)). How the kit is published and measured is in
[its README](../README.md#working-on-the-kit).
