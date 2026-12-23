# The command

`fp-plugin` comes with the kit and runs on Bun. Run it in the plugin's folder, or give the folder after the command:
`bunx fp-plugin build`, or `bun run build` with the scripts a new plugin has.

| Command | What it does |
|---|---|
| `fp-plugin create [folder]` | a new plugin in that folder, the kit installed. `bun create @frameplayer/plugin` is the same, without the kit installed first. In a terminal it asks for what is not given: `--name`, `--author`, `--id`, `--description`, `--host` (a site) or `--server` (the viewer's own server), and `--repository <owner>/<name>` (on GitHub, for the README's install button). `--yes` (ask nothing; the folder is then required), `--no-install` |
| `fp-plugin dev` | builds into `dist/dev` at every change of `plugin.json`, its icon, `locales/`, `src/` or what that imports from elsewhere, and offers each build to a player whose developer mode is on, which loads it at once ([Running it in the player](getting-started.md#running-it-in-the-player)); `localhost` hosts are allowed. The build is a copy beside the released plugin: `<id>.dev`, with "(Dev)" after its name; `--same-id` keeps the plugin's own, and builds into `dist/plugin`. `--no-link` offers nothing |
| `fp-plugin build` | into `dist/plugin` once, under the plugin's own id |
| `fp-plugin check` | the types of the code and the components, by `tsconfig.json` (svelte-check, as the kit has it). `--watch` |
| `fp-plugin validate` | says what is wrong, writes nothing |
| `fp-plugin pack` | `<id>-<version>.fpplugin`, the file a viewer installs. The same sources give the same bytes |
| `fp-plugin trace < error.txt` | an error from the player's log, in the lines of your own files |
| `fp-plugin catalog fill <entry.json>` | writes the fields a catalog entry takes from its package ([Publishing](publishing.md#the-catalog)) |
| `fp-plugin catalog check <entry.json>` | checks the entry as the catalog's pull request will, rebuilding the release from its commit; `--no-rebuild` leaves the rebuild out |

The player writes an error as `plugin:7561:39`, a place in `main.js`. `trace` needs the `main.js.map` of the
same build (it takes the last one, of `dev` or `build`; `--out` names another), and the map is never in the package.
