# @frameplayer/create-plugin

Starts a plugin for [Frame Player 2](https://frameplayer.app) in a folder of its own, with the kit
([`@frameplayer/plugin`](https://www.npmjs.com/package/@frameplayer/plugin)) installed:

```bash
bun create @frameplayer/plugin my-plugin
cd my-plugin
bun run dev
```

It asks for the plugin's id and name; `--id`, `--name`, `--yes` (ask nothing) and `--no-install` are taken too.
It needs [Bun](https://bun.sh) 1.4 or later. The documentation: https://frameplayer.app/plugins/docs
