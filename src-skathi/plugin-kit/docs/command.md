# The command

`fp-plugin` comes with the kit. Run it in the plugin's folder, or give the folder after the command.

| Command | What it does |
|---|---|
| `fp-plugin dev` | builds into `dist/plugin` at every change of `plugin.json`, `locales/`, `src/` or what that imports from elsewhere, which the player takes when the plugin is next switched on or the player starts; `localhost` hosts are allowed |
| `fp-plugin build` | the same, once |
| `fp-plugin validate` | says what is wrong, writes nothing |
| `fp-plugin pack` | `<id>-<version>.fpplugin`, the file a viewer installs. The same sources give the same bytes |
| `fp-plugin trace < error.txt` | an error from the player's log, in the lines of your own files |

The player writes an error as `plugin:7561:39`, a place in `main.js`. `trace` needs the `main.js.map` of the
same build, and the map is never in the package.

Type-checking a plugin: [Getting started](getting-started.md#running-it-in-the-player).
