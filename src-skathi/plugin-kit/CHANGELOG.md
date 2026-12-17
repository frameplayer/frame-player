# Changelog — @frameplayer/plugin

Each version of the kit, newest first. Written by `src-skathi/scripts/set-version.mjs release` from the
changesets in `.changeset-v2/` that name `"@frameplayer/plugin"`.

## 0.1.0-beta.3 (2026-12-17)

### New

- **Developer mode for plugins: `bun run dev` shows up in the player by itself.** Switch on Settings → Plugins → Developer mode once, and the player picks up every `bun run dev` on the computer: it asks once whether to run the plugin from its folder, then loads each new build by itself, redrawing an open section in place. No more pointing the player at `dist/plugin` and switching the plugin off and on after a change. `fp-plugin dev --no-link` keeps a build to itself.

### Improvements and fixes

- **The kit carries its changelog.** The package now includes `CHANGELOG.md`, with what each version of the kit changed.

## 0.1.0-beta.2 (2026-12-17)

### New

- **A test helper.** `@frameplayer/plugin/test` starts a plugin in a test without a player: `startPlugin` mounts its surfaces, hands it the player's handles and reads what it drew (`docs/testing.md`).
- **Long lists in a select.** `fp-select` takes up to 5000 choices; a player that unfolds one with more than 30 gives it a field to find one, and draws only the rows in view. A kit sends a list that long only to a player that says it reads one.

### Improvements and fixes

- **Long text in `fp-detail` folds.** Text over five lines is shown in five, with a button for the rest.

## 0.1.0-beta.1

The first published version.
