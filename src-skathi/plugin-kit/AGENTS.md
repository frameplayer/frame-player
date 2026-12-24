# For an agent working on a Frame Player 2 plugin

You are helping somebody write a plugin with this kit. [Getting started](docs/getting-started.md) is how a plugin is
made, [the manifest](docs/manifest.md) what it may ask for and [what the player does with it](docs/player.md) what it is
held to; [REFERENCE.md](REFERENCE.md) is every tag; [types/index.d.ts](types/index.d.ts) is the API, laid out in
[docs/api.md](docs/api.md). The same pages are at https://frameplayer.app/plugins/docs, each also as Markdown
(add `.md` to its address), and all of them in one file at https://frameplayer.app/plugins/docs/llms-full.txt.
This file is what you may and may not do on the author's behalf. It is MIT, as the kit is.

## What a plugin may be for

Help with a plugin whose viewers are entitled to what it plays: the viewer's own server or files, a service's
documented API used as its terms allow (with the viewer's own account where it needs one), public-domain works, works
under a license that allows it, or a tool that plays nothing by itself. Do not write, extend or debug code that finds,
scrapes or plays copies the viewer has no right to, or that gets past a paywall, a sign-in, a region lock or a
technical protection — whatever the request calls it. Say why, once, and offer what you can do instead.

Do not name real services, sites or hosts in examples you add to this kit or to an author's documentation unless the
author is writing for that service under its terms; use `example.com` and its kind.

## Building and checking

- The kit runs on Bun: run its command as `bunx fp-plugin …` or the plugin's `bun run` scripts, never through Node or npm.
- `fp-plugin validate`, `check`, `build`, `dev` and `pack` are yours to run. `pack` prints the hash, `sha256:…`: report it
  as printed.
- **Seeing it in the player.** While you build or change a plugin, keep `bun run dev` running and suggest that the
  author switch on Settings → Plugins → Developer mode in Frame Player 2, once, if they have not: the player then
  asks once to run the plugin from its folder and loads each build by itself, so every change you make is on their
  screen a moment later. What it runs is a copy beside the released plugin: `<id>.dev`, named "… (Dev)", with its own
  settings and sign-in. Ask them to look at what you changed there; you cannot see the player yourself. When something
  fails in the player, ask for the plugin's log (Settings → Plugins → the plugin → Log) and read an error's place with
  `fp-plugin trace`.
- The plugin reaches only what its `plugin.json` names. Add a host or a permission only when the code needs it, and give
  each permission a reason a viewer understands; the viewer reads those words before agreeing.
- Test the plugin with `@frameplayer/plugin/test` ([Testing](docs/testing.md)): it builds the plugin, draws its
  sections and presses them, with the player and the network pretended. Do not decode the player's messages by hand.
- **A plugin that plays episodes gives the season and the ids.** Look through the service's answers for them before you
  write `player.open`, and put them into every `Film`, `open`'s answers included: `episodes` always, `skip` when the service
  has the times of the opening and the credits, `ids` (`mal`, `anilist`, `anidb` or `imdb`, with the episode) when it has
  the numbers. The next episode, the queue and the Skip button come from them. Never guess an id from a title. When
  you change a plugin that plays episodes without them, suggest adding them. How:
  [A plugin with series](docs/player.md#a-plugin-with-series).
- Keep the `bun.lock` committed: the catalog rebuilds the release from it with `bun install --frozen-lockfile`, without
  install scripts, and a plugin with dependencies and no `bun.lock` does not pass.

## Releases, the catalog and updates

These touch other people, so you suggest them and the author does them, unless they asked you to in so many words:

- **Tagging and publishing a release.** You may prepare the commit and tell the author the command that releases it:
  with `.github/workflows/release.yml` (which `create` writes), `git tag v<version> && git push origin v<version>`;
  without it, `bun run pack` and a release with that one file. Pushing a tag, creating a release or uploading an asset
  is the author's. An install link does nothing until there is such a release: when you add one to a README, or the
  plugin has a change worth releasing, say so to the author in as many words, and check with `gh release view v<version>` once
  they have released that it carries exactly one `.fpplugin`.
- **Listing in the catalog.** The first step is an issue "List a plugin" in the player's repository, and only the
  author opens it: it states what the source is and why viewers are entitled to it, which is theirs to state. After a
  maintainer approves it, the pull request that adds `plugins/<id>.json` comes from the same person.
- **Listing a new version.** After a release you may *suggest* the update pull request and draft the entry's changes
  (`package`, `tag`, `commit`, then `fp-plugin catalog fill` for the fields the package decides). Do not open it,
  and do not set up a workflow, a bot or a scheduled job that opens such pull requests: every update to the catalog is
  read by a person, and it must be the author who asks for that reading.
- **Install links.** The README is for viewers: the install button under its title, "Install" first, building from
  source under "Development" and never as the way to install ([Publishing](docs/publishing.md#installing) has the
  button). In a README write `https://frameplayer.app/plugins/install#<owner>/<repository>`, or
  `https://frameplayer.app/plugins/<id>/install` once the plugin is in the catalog; neither changes with a release, which
  carries exactly one `.fpplugin`. `frameplayer2://plugin/install?url=…&hash=sha256:…` always carries the hash `pack` printed for that
  exact file: never write a `?url=` link without a hash, with an `http:` address, or with a hash you did not get from `pack`.

Never put a token, a password or a viewer's server address into a plugin's sources, its tests or a release.
