# For an agent

This is a plugin for Frame Player 2, made with `@frameplayer/plugin`. Before changing anything, read
`node_modules/@frameplayer/plugin/AGENTS.md`: what you may and may not do on the author's behalf, and where the
documentation is. Run commands with Bun: `bun run dev`, `bun run check`, `bunx fp-plugin validate`.

If it plays episodes, give `episodes`, and `skip` and `ids` where the service has them, in every film it opens: the queue, the
next episode and the Skip button come from them ("A plugin with series" in `node_modules/@frameplayer/plugin/docs/player.md`).

**The README is for viewers.** Keep the install button where `create` put it, under the title and the one sentence
about the plugin, and the "Install" section first: a viewer should not need Bun, git or a terminal to get the plugin.
The button's link is `https://frameplayer.app/plugins/install#<owner>/<repository>`; if it still says
`OWNER/REPOSITORY`, put the repository's own there once it is on GitHub (`git remote get-url origin`). Once the plugin
is in the catalog, its link there (`https://frameplayer.app/plugins/<id>/install`) is the better one. Building from
source belongs under "Development", never as the way to install.

**The button works only after a release.** It installs the one `.fpplugin` of the repository's latest release, and a
repository without one has nothing to install. `.github/workflows/release.yml` makes that release when a tag
`v<version of plugin.json>` is pushed. Pushing the tag is the author's (`node_modules/@frameplayer/plugin/AGENTS.md`,
"Releases"): when the README gets its button, or the plugin a change worth releasing, tell the author the two commands
(`git tag v<version> && git push origin v<version>`), and check afterwards with `gh release view v<version>` that the release
carries exactly one `.fpplugin`. The workflow installs with `--frozen-lockfile`, so `bun.lock` must be committed
before the first tag. The whole of it: `node_modules/@frameplayer/plugin/docs/publishing.md`.
