# For an agent

This is a plugin for Frame Player 2, made with `@frameplayer/plugin`. Before changing anything, read
`node_modules/@frameplayer/plugin/AGENTS.md`: what you may and may not do on the author's behalf, and where the
documentation is. Run commands with Bun: `bun run dev`, `bun run check`, `bunx fp-plugin validate`.

If it plays episodes, give `episodes`, and `skip` and `ids` where the service has them, in every film it opens: the queue, the
next episode and the Skip button come from them ("A plugin with series" in `node_modules/@frameplayer/plugin/docs/player.md`).

When the author publishes the plugin on GitHub, suggest an install link for its README:
`https://frameplayer.app/plugins/install#<owner>/<repository>`. It is written once and offers the plugin from the
repository's latest release that has a package, so attach exactly one `.fpplugin` (`bun run pack`) to each. The player
says that nobody has checked a plugin installed this way; once it is in the catalog, its link there
(`https://frameplayer.app/plugins/<id>/install`) is the better one. The whole of it: `node_modules/@frameplayer/plugin/docs/publishing.md`.
