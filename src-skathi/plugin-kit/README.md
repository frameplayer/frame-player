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
- [Testing](docs/testing.md): a plugin run in `bun test`, its sections pressed, the player pretended.
- [The command](docs/command.md): `fp-plugin create`, `dev`, `build`, `check`, `validate`, `pack`, `trace`, `catalog`.
- [Publishing](docs/publishing.md): the package, install links and the catalog.
- [For an agent](AGENTS.md): what an AI agent may and may not do on an author's behalf.

The kit is MIT ([LICENSE](LICENSE)): your plugin may have any licence; the player itself is GPL-3.0-or-later.
`harness/` builds the player's own components, so it is GPL as they are, and is not part of the kit.

## Working on the kit

The interface is defined in `app/src/lib/plugins/ui/schema.ts`. After a change there, or to the comments of
`types/index.d.ts`: `bun run generate`, which writes `REFERENCE.md` and `docs/api.md`.

A page of `docs/` is also a page of the site: `site/src/plugin-docs.ts` lists them, and a new page goes there too.

```bash
bun run test                  # the kit: Svelte's features, the package, trace, create
bun scripts/record.mjs        # the streams that the page's tests replay
```

`template/` is what `fp-plugin create` writes: `common`, and `site` or `server` by where the films come from (`{{id}}`, `{{name}}`, `{{host}}`, `{{package}}` and `{{kit}}` filled in;
`gitignore` becomes `.gitignore`, which npm leaves out of a package). `create/scoped` and `create/global` are the two
packages `bun create` runs, `@frameplayer/create-plugin` and `create-frameplayer-plugin`: each only calls the kit's
`create`.

### Publishing the kit

`.github/workflows/plugin-kit.yml` publishes the kit and the two create packages when a push to `main` brings a
version npm does not have. The version is not raised by hand: a change to the kit gets a changeset in
`.changeset-v2/` that names `"@frameplayer/plugin"` (`patch`, `minor`, or `none` for a change not worth a version;
`.changeset-v2/README.md`), and version 2's release (`bun run set-version-v2 release` at the repository root)
raises `version` here and in both `create/*/package.json`, with each create package's dependency on the kit
(`test/create.test.mjs` holds the four to one), and writes `CHANGELOG.md`. `release.json` keeps a hash of the
package's files at the last release, and `set-version-v2 check` (a gate of `src-skathi/app`) fails on a change
to them that no pending changeset names. A version like `0.2.0-beta.1` goes to the dist-tag `beta`, and to
`latest` as well while npm has no stable version of the kit; one without a pre-release part goes to `latest`.
The create packages always go to `latest`, since `bun create` asks for it and each pins its kit exactly. Before
packing, the workflow runs `scripts/stage-package.mjs`, which puts the catalog's tool beside the kit
(`catalog/`, for `fp-plugin catalog`) with the commit it is published from, and builds a plugin made by `create`
against the packed kit.

It publishes with npm's trusted publishing, so no npm token is kept. Trusted publishing cannot create a package,
so each package's **first** version goes up another way, once:

1. A granular access token on npmjs.com, short-lived, with read and write to all packages (one of the three has no
   scope) and two-factor authentication bypassed for it, from an account in the `frameplayer` organisation, as the
   repository's secret `NPM_TOKEN`; then run the workflow (Actions → Plugin kit →
   Run workflow on `main`). Or, by hand: `bun scripts/stage-package.mjs`, `bun pm pack` in each of the three
   folders, and `npm publish <file>.tgz --access public` (with `--tag beta` for the kit) from an account in the
   organisation.
2. On npmjs.com, for each of the three packages: Settings → Trusted publishing → GitHub Actions, organisation
   `frameplayer`, repository `frame-player`, workflow `plugin-kit.yml`, environment `npm`,
   with `npm publish` allowed. For the kit also "Allow npm dist-tag", with which the workflow moves `latest`.
3. Delete the `NPM_TOKEN` secret and the token. Every later version is published by the workflow alone.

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
