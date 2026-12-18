# @frameplayer/create-plugin

Starts a plugin for [Frame Player 2](https://frameplayer.app) in a folder of its own, with the kit
([`@frameplayer/plugin`](https://www.npmjs.com/package/@frameplayer/plugin)) installed:

```bash
bun create @frameplayer/plugin
cd frameplayer-plugin-archive     # the folder you named
bun run dev
```

It asks for the plugin's name, folder, author, id, description and where its films come from (a site, or
the viewer's own server), and writes the files once you agree. Each has
an option (`--help` lists them); with a folder and `--yes` it asks nothing.
It needs [Bun](https://bun.sh) 1.4 or later. The documentation: https://frameplayer.app/plugins/docs
