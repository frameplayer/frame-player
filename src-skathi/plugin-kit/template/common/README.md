# {{name}}

A plugin for [Frame Player 2](https://frameplayer.app/v2).

<!--
  The button installs the plugin from this repository's latest release that has a `.fpplugin`, so it works from
  the first release on: see "Releases" below.{{repositoryNote}}
-->
<a href="https://frameplayer.app/plugins/install#{{repository}}"><img src="https://frameplayer.app/plugins/install-button.svg" alt="Install in Frame Player 2" height="44"></a>

## Install

Press the button above with Frame Player 2 (beta 108 or later) installed. The player shows what the plugin may do
and installs it only when you agree.

Or download the `.fpplugin` file from the newest of the [releases](https://github.com/{{repository}}/releases), and
double-click it or drop it on the player.

## Development

```bash
bun install
bun run dev       # builds at every change; the player loads each build with Settings → Plugins → Developer mode on
bun run check     # the types
bun run pack      # the .fpplugin a viewer installs, and its hash
```

Commit `bun.lock`: the release workflow, and the catalog, install from it with `--frozen-lockfile`.

## Releases

Push a tag of `version` in `plugin.json`, with a `v` before it. The first release is the version `create` wrote:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

For each one after it, raise `version` first, commit, and tag that version.

`.github/workflows/release.yml` builds the package from that commit and attaches it to a GitHub release (a
version like `0.2.0-beta.1` makes a pre-release). The install button above takes the plugin from there, so it
needs no change when a version comes out.

The documentation: https://frameplayer.app/plugins/docs ([Publishing](https://frameplayer.app/plugins/docs/publishing))
