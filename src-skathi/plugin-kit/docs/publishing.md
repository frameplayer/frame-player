# Publishing

A release of a plugin is a tag in its repository and the package as an asset of that release, made by `fp-plugin pack`
from the tagged commit and nothing else: the same sources give the same bytes, and that is what lets anyone check that
the package is the source. `pack` prints the hash of the package's files, `sha256:<64 hex digits>`; a link
to one exact file and the catalog carry that hash, and the player installs nothing else. Commit the `bun.lock` beside `package.json`: the catalog rebuilds a release from it with
`bun install --frozen-lockfile`, and a plugin with dependencies and no `bun.lock` does not pass its check.

## A release

A plugin made by `create` has `.github/workflows/release.yml`. Push the tag of `version` in `plugin.json` (the first
release is the version `create` wrote; for each after it, raise `version` and commit first):

```bash
git tag v0.2.0 && git push origin v0.2.0
```

The workflow checks that the tag is the manifest's version, runs `bun install --frozen-lockfile`, `check` and `pack`
on that commit, and attaches the one `.fpplugin` to a GitHub release, with the hash in its notes; a version with a
pre-release part (`0.2.0-beta.1`) makes a pre-release. Without the workflow, do the same by hand: `bun run pack`,
then a release of the tag with `dist/<id>-<version>.fpplugin` attached and nothing else.

## Installing

A viewer installs a package these ways:

- **The file.** Double-click a `.fpplugin`, drop it on the player, or Settings → Plugins → Install a plugin.
- **A link to your repository**, for a README. Write it once:
  `https://frameplayer.app/plugins/install#<owner>/<repository>`. The page names the repository, says that nobody has
  checked the plugin, and opens the player at a press (`frameplayer2://plugin/install?github=<owner>/<repository>`).
  After the viewer agrees, the player takes the one `.fpplugin` attached to the repository's latest release on GitHub, and
  checks it against the size and the digest GitHub gives (only the size, if GitHub gives no digest). So attach exactly one package to a release. If the latest release
  has none, the newest of the last 20 that has one is taken, a full release before a pre-release. The link trusts the
  name: if you rename the repository or your account, change the link, because whoever takes the old name gets it. The
  player needs to be 2.0.0-beta.108 or later. Until the repository has a release with a package, the page says so and
  offers no button. As a button, under the README's title (`create` writes it there):

  ```html
  <a href="https://frameplayer.app/plugins/install#<owner>/<repository>"><img src="https://frameplayer.app/plugins/install-button.svg" alt="Install in Frame Player 2" height="44"></a>
  ```

  Put it, and the file from the latest release, first in the README: building from source is for developers, and a
  viewer should not need a terminal to install.
- **A link to one exact file**, with its hash, for a page of your own:
  `frameplayer2://plugin/install?url=<https address of the .fpplugin>&hash=sha256:<hex>` (both values URL-encoded).
  The link only asks: the player downloads nothing until the viewer agrees, then only over HTTPS, at most 16 MiB, from
  public addresses, and installs nothing whose files do not have that hash. The sheet says the plugin was not reviewed.
- **The catalog**, at frameplayer.app/plugins, whose button is `frameplayer2://plugin/install?catalog=<id>`.
  In your README link `https://frameplayer.app/plugins/<id>/install`, which opens the player by itself: GitHub, and most
  places where people write, keep only `http(s)` links.

Every way refuses a version lower than the one installed (the viewer removes the plugin to go back), a link refuses to
replace a plugin running from a developer's folder, and a new plugin is switched on only when the viewer says so: the
sheet has "Install" and "Install and switch on", neither of them the default (an update keeps the switch it had).

## Names

| What | Like this |
|---|---|
| The repository | `frameplayer-plugin-archive`: `frameplayer-plugin-`, then what the plugin brings. `bun create @frameplayer/plugin` offers it as the folder's name, and leaves the prefix out of the name and the id it makes from a folder. |
| `id` | `your-name.archive`. It never changes, so choose it first. |
| `name` | `Archive`: what a viewer calls it, without "plugin" or "Frame Player". |
| The repository's topic | `frameplayer2-plugin`: [the topic's page](https://github.com/topics/frameplayer2-plugin) is where people find plugins that are not in the catalog. |

These are advice, except the id's letters: neither the player nor the catalog asks what a repository is called. A plugin
for a service you do not run should say in its description that it is unofficial.

## The catalog

The catalog lists plugins a person has reviewed, each pinned to one release by its hash. What may be listed, and the
steps, are in [the catalog's policy](../../../plugins/README.md); in short: an issue "List a
plugin" first, and once a maintainer approves it, a pull request that adds `plugins/<id>.json` and names the issue as
`Listing: #<number>`. A check downloads your package, rebuilds it from the tagged commit with this kit and compares the
hashes, and a person reads the code.

The catalog's link shows your plugin's card before anything is downloaded: its name and description (in every language
of `locales/`, through `manifest.name` and `manifest.description`), `author`, `glyph`, `icon` and `accent` from
`plugin.json`, the category, and your GitHub picture. They are read from the package into the entry by
`fp-plugin catalog fill plugins/<id>.json`, and the check holds the entry to them. `fill` also writes the icon itself,
`plugins/icons/<id>.png`: commit it with the entry. Run it from your plugin's folder
(`bunx fp-plugin catalog fill <path to the entry>`), so that it is the kit you packed with: it writes that kit's
commit into the entry as `kit`, and the catalog rebuilds your release with the same kit.
`fp-plugin catalog check <path to the entry>` then checks it as the pull request will.

**A logo that is not yours** needs its owner's leave. Use a service's logo or name mark only when the plugin is that
project's own, or when the mark's published terms allow it; otherwise draw an icon of your own. Say which in the pull
request, with a link to the terms.

**A new version is listed by hand.** Make the release as above, change the entry's `package`, `tag` and `commit`, run
`fp-plugin catalog fill` for the rest, and open a pull request from one of the logins under its `maintainers`. Nothing opens that pull request for you, on purpose: every update is read by a person
before viewers get it. Until it is merged, the catalog installs the version listed now.
