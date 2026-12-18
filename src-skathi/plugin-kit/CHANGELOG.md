# Changelog — @frameplayer/plugin

Each version of the kit, newest first. Written by `src-skathi/scripts/set-version.mjs release` from the
changesets in `.changeset-v2/` that name `"@frameplayer/plugin"`.

## 0.1.0-beta.4 (2026-12-18)

### New

- **Starting a plugin is a short dialog.** `bun create @frameplayer/plugin` now works without a folder: it asks for the plugin's name, folder, author, id, description and where its films come from, checks each answer, shows them all and writes nothing before you agree. A folder named `frameplayer-plugin-archive`, the name now advised for a plugin's repository, gives a plugin called "Archive" rather than "Frameplayer plugin archive". For films on the viewer's own server, such as a media server at home, the new plugin already asks for the address and an access key. Every question has an option too, with `--author`, `--description`, `--host` and `--server` new.
- **A plugin can ask which of its permissions it has.** `app.allowed('playback')` says whether the viewer has given a permission your `plugin.json` declares, so a settings page can explain why a setting does nothing without it. It works in the players already out. The testing guide now says which version of the kit has the test helper.
- **`onend` comes again when a page added no cards.** `<fp-shelf>`, `<fp-grid>` and `<fp-list>` take a `page`: what you have read so far, such as the cursor for the next page. When it changes while the viewer is still near the end, `onend` comes again even though the number of cards is the same, once for each value. Without `page`, and in a player before this change, it comes once for each number of cards, as before.
- **The viewer comes back to the card they opened.** Give an `<fp-card>` an `id`, your own name for the film, and the player brings the viewer back to it when they return from the `<fp-detail>` it opened: the list is scrolled to where it was and the card has the keyboard. `onback` now comes from Escape too, and counts as the viewer's press. A player before this change ignores `id`.
- **Several streams of one film, and replacing the one that plays.** `Film.variants` lists a film's translations or cuts that are streams of their own, and `Film.variant` says which one plays: the player's audio menu offers them and calls `open` with `variant` when the viewer chooses. `player.replace(session, film)` puts another stream in the place of your own one that plays, when an address expired or a server stopped answering. Place, pause, queue and the viewer's tracks are kept, and the `stopped` and `started` of the two sessions name each other in `replacedBy` and `replaces`.
- **A plugin can play from servers its own code cannot reach.** A plugin now lists the servers its video, subtitles and pictures come from apart from the ones its code connects to. The player loads from them, and being on that list gives the plugin's own code no access there. The question before a plugin is installed has a line of its own for them, as do the settings and the catalog, and an update that adds one asks again. Such a plugin needs no network permission to play a film. A player older than this ignores the list and cannot open those films.
- **`Film.episodes` takes up to 5000.** Name the whole season, not the 300 around the film: the viewer finds any of them in the player's queue. A player from before this takes 300, and the kit sends it the part around the film by itself.
- **`open` can say why there is no film.** `Plugin.open` may return a `Refusal`: `{ refused: 'sign-in' | 'no-access' | 'no-variant' | 'unavailable' | 'network' }`, which the player says in the viewer's language, and an `action` for its one button: your settings, a section of yours at a `route`, or the same request again.

### Improvements and fixes

- **The test helper reads an attribute without a value as the player does.** In `@frameplayer/plugin/test`, pressing an `<fp-button submit>` sends its form. Before, only `submit={true}` did, and a disabled `<fp-button disabled>` could be pressed. A busy button now refuses a press, and a button that sends its form gets its own `press` first.
- **`player.open` answers with the session of the opening.** The player has always answered `{ session }`, and the types said nothing came back. `player.open` is now typed `Promise<{ session: number }>`, and the number is the one every `playback` event of that opening carries, so two quick openings of one film can be told apart. A later opening has a higher number until the player is closed, and events may arrive before the answer does.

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
