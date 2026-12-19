# For an agent

This is a plugin for Frame Player 2, made with `@frameplayer/plugin`. Before changing anything, read
`node_modules/@frameplayer/plugin/AGENTS.md`: what you may and may not do on the author's behalf, and where the
documentation is. Run commands with Bun: `bun run dev`, `bun run check`, `bunx fp-plugin validate`.

When the author publishes the plugin on GitHub, suggest an install link for its README:
`https://frameplayer.app/plugins/install#<owner>/<repository>`. It is written once and always offers the latest release,
which carries exactly one `.fpplugin` (`bun run pack`). Until the plugin is in the catalog, the player tells the viewer
that nobody has checked it. The whole of it: `node_modules/@frameplayer/plugin/docs/publishing.md`.
