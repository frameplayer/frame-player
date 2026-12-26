# Changelog — @frameplayer/plugin

Each version of the kit, newest first. Written by `src-skathi/scripts/set-version.mjs release` from the
changesets in `.changeset-v2/` that name `"@frameplayer/plugin"`.

## 0.1.0-beta.18 (2026-12-26)

### New

- **A film's variants can be subtitles.** `FilmVariant.kind: 'subtitle'` lists a stream in the player's subtitle menu instead of the audio one: subtitles made for another release, or drawn into another stream's picture. `off: true` marks the stream with a clean picture, which the menu's Off then leads to. The subtitles the returned film names in `subtitle`, or its first, win over the viewer's earlier choice, and `subtitle: false` says they are in the picture. A player from before this lists every variant in the audio menu.

## 0.1.0-beta.17 (2026-12-23)

### New

- **A new plugin comes with an install button and a release workflow.** `create` writes a README for viewers, with an "Install in Frame Player 2" button under the title, and a GitHub workflow that builds the package and attaches it to a release when you push a tag of the plugin's version, so the button works from the first release. `--repository <owner>/<name>` (or the new question) fills in the button's link.

## 0.1.0-beta.16 (2026-12-22)

### New

- **A page of the viewer's own server opens in the browser over `http`.** `app.openExternal` opens an `http` page too when it is at an address the viewer allowed the plugin (`userHosts`, `requestOrigin`): a server at home, with a code to enter on it. Any other page is still `https` alone, and still in answer to a press. A player before this one refuses it with an error, so catch it and show the address. `startPlugin` checks the address by the player's rule, and now refuses one with a user name in it; whether the viewer pressed, and the limit of three a minute, only the player checks.

## 0.1.0-beta.15 (2026-12-21)

### New

- **A card can have a menu of its own.** `<fp-card menu={[{ id: 'site', label: 'Open on the site', icon: 'external' }]} onmenu={({ id }) => …}>` puts up to eight rows of yours into the player's own menu. The card gets a “…” button that opens it, and a right click does too, as do a Control-click on a Mac and the menu key or Shift+F10 from the keyboard. Each row has an `id` your handler is given and a `label`, and an `icon` or a `glyph` if you like. A choice is the viewer's press, so `app.openExternal` may answer it with the film's page on your service's site. A card without `onmenu`, or a disabled one, has no button and no menu, and a player from before this opens none. In a test, `page.menu(card, id)` chooses a row.

### Improvements and fixes

- **What a listed plugin shows, in the reader's language.** A catalog entry may say what its source is in other languages too, in `contents` beside the English `content`: the plugin's page on frameplayer.app shows it to who reads in them. `fp-plugin catalog check` knows the field.

## 0.1.0-beta.14 (2026-12-21)

### Improvements and fixes

- **Plugins reach a home server by its name.** A plugin that connects to your own server takes its name on the home network, `http://nas:8096` or `http://media.local`, and no longer only its address in digits. The player looks the name up, shows which addresses it leads to and asks before the plugin may connect. If the name is not found, or leads out of your network, the plugin is told to ask for the address in digits.

## 0.1.0-beta.13 (2026-12-20)

### New

- **Plugin films in a room: show the title, and open them with the same plugin.** When you watch a plugin's film together, the player asks once per plugin whether the room may see what it is. If you agree, the others see the title and the length instead of "A hidden file", and where the plugin allows it they can open the film through their own copy of the plugin and their own account. The video's address is never sent. Your answer is in the plugin's settings. For plugin authors: mark a film with `shareable: true` when its `key` and `source` mean the same for every viewer and hold nothing private; a request made from a room comes to `open` with `room: true`.

## 0.1.0-beta.12 (2026-12-20)

### New

- **A box for a link or a key to copy.** `<fp-copy label="Address" value={url} />` shows a link, an access key or another value of up to 8192 characters with the player's Copy button. `<fp-code>` stays for short codes that are typed by hand. A player from before this tag draws nothing in its place.

## 0.1.0-beta.11 (2026-12-19)

### New

- **Say which title a film is, and the Skip button finds its opening.** `Film.ids` takes the numbers your service has for a title in the public catalogs (`mal`, `anilist`, `anidb`, `tmdb`, `imdb`) with its `episode`, and its `season` for a series on TMDB or IMDb. Where you give no `skip` and the player's own search finds nothing, the Skip button then offers the opening, the recap and the credits other viewers marked. One of the first three, or `imdb`, is enough; `tmdb` alone finds only an anime's episode, and an AniDB number that a season shares with its later part finds nothing by itself. The player looks in databases it keeps on the viewer's computer, so the ids are sent nowhere. A player from before this ignores the field. The documentation and the kit's instructions for agents now say what a plugin with series should give, and why.

## 0.1.0-beta.10 (2026-12-19)

### New

- **A card can fetch the pictures of the page it opens.** `<fp-card prefetch={[poster, backdrop]}>` names up to three pictures of the page the card opens, by the addresses that page uses. While the card is in sight and nothing on screen is still loading, the player fetches them in the background, a few at a time for all cards, so they may already be there when the page opens. It is a help, not a promise. A player from before this ignores it.
- **A button's tip, a large icon button, and an icon for starting over.** `<fp-button tip="1 h 25 min left">` shows a few words under the pointer, for what a button with words leaves unsaid, such as how much is left of what it resumes. `<fp-button size="l" icon=… label=…>` draws an icon alone large, as tall as the buttons with words beside it; with `kind="primary"` it is round and filled like what is left of a resume button, for starting over beside it. The icons gain `start` (to the beginning). A player from before this shows no tip and draws the icon at its usual size. It does not know `start`: a button of that icon alone is empty there and a title's action with it is left out, so give a `glyph` in its place where older players matter.
- **A `glyph` can have colors of its own.** A mark, a fact, a button or a title's action can carry a drawing in color, such as the mark of a rating service: `glyph={[{ d: 'M…', fill: '#fa320a' }, …]}`, up to 16 filled shapes in the same 24 by 24 box as before. A shape without a `fill` takes the color of the text. Name an `icon` as well: a player from before this draws that one.

### Improvements and fixes

- **The documentation points at a whole plugin to read.** Getting started now sends you to the source of Jellyfin Client, a complete plugin in a repository of its own, instead of two samples that only ran from the player’s repository. How to work on the kit itself is a page of its own.

## 0.1.0-beta.9 (2026-12-19)

### New

- **The plugin you are writing runs beside the released one.** `fp-plugin dev` (`bun run dev`) now builds a copy of the plugin under an id of its own: `<id>.dev`, with "(Dev)" after its name and its sections' titles, in `dist/dev`. The player runs it next to the plugin you have installed, each with its own settings, sign-in and permissions, so you no longer remove the one to work on the other. `fp-plugin build` and `fp-plugin pack` keep your id and name, and `fp-plugin dev --same-id` does as before, in `dist/plugin`. If the player already runs your plugin from its folder, it asks once about the copy; remove the old entry in Settings → Plugins. A new plugin's README and its notes for an agent now say how to give viewers an install link.

## 0.1.0-beta.8 (2026-12-19)

### New

- **An install link for a plugin that is not in the catalog.** `https://frameplayer.app/plugins/install#owner/repository`, with a GitHub repository after the `#`, opens the player and offers the plugin from that repository's latest release. An author puts it in a README once, and it goes on working with every new release. The page and the player both say that nobody has checked the plugin, and nothing is downloaded before you agree.

## 0.1.0-beta.7 (2026-12-19)

### Improvements and fixes

- **A plugin’s resume button fills with how much was watched.** The button that goes on with a film shows how far you got as its own color, in place of a short line under its words. A text beside buttons on a plugin’s page also stands level with them now.
- **Screenshots of a listed plugin.** `fp-plugin catalog check` knows the `screenshots` of a catalog entry: up to five pictures in `plugins/screenshots/<id>/`, shown on the plugin’s page on frameplayer.app.

## 0.1.0-beta.6 (2026-12-18)

### New

- **A plugin can have a colored icon and a color of its own.** `"icon": "icon.png"` in `plugin.json` names a square PNG in the plugin's folder (64 to 512 pixels a side, at most 32 KiB, not animated), and `"accent": "#22b8c9"` its color. The player draws the icon in the place of the glyph, on a tile tinted with the accent, and so does the catalog, where the Install button of the plugin's page takes the accent too, darkened where white words need it. The build puts the picture into the package's `plugin.json`, `fp-plugin dev` builds again when it changes, and `fp-plugin catalog fill` writes it beside the entry. Keep the `glyph`: players from before this, and places with one color, draw that. The catalog's policy now says when an icon may be a service's own logo.

## 0.1.0-beta.5 (2026-12-18)

### New

- **A card's mark can show whose rating it is.** A mark of `<fp-card>` takes `glyph`, a line drawing before its text in its color (path data in a 24 by 24 box, as a button's; `wide: true` for a 36 by 24 plaque), and `label`, what the drawing stands for, shown under the pointer and read to a screen reader. A player from before this shows the text alone.
- **A card can have a play button.** Listen for `play` on an `<fp-card>` (`onplay`) and the player draws a round see-through play button in the middle of its picture, in a shelf or a grid. A press on the button is `play`, anywhere else on the card still `press`; from the keyboard, Tab goes from the card to its button. It is the viewer's press as any other, so `player.open` may follow it: a "Continue watching" card can open the film's page and play from its button, as media servers' own apps do. Give `onplay` only to the cards that play: an `onplay` attribute is a listener even when its value is empty. A player from before this draws no button, and the card is only pressed.
- **A title's page with a backdrop, and choices that fit beside buttons.** `<fp-detail backdrop>` draws a wide picture across the top of the page, from edge to edge of the sheet, with the name and the facts on its lower edge and the poster overlapping it; the description and the page's children stand beside the poster. `<fp-select compact icon="audio">` is a small rounded button as wide as its value, for a film's sound or subtitles beside its play button. `<fp-button progress={0.34}>` draws how much was watched along the button's bottom edge. Three icons join the list: `audio`, `subs` and `repeat`. A player from before this draws the page without the backdrop and the choices at full size.
- **A title's page has colored ratings, a watched line and its own small buttons.** A fact of `<fp-detail>` may be a mark, as a card's: `{ text: '7.7', icon: 'star' }` or `{ text: '95%', tone: 'ok' }`, and a mark takes `icon`, an icon of the player, beside `glyph`. `progress` draws how much was watched along the bottom edge of the poster, and `watched` the tick a card has. `actions` puts up to five round icon buttons at the end of the title's line (watched, a favorite, a list), each with its label under the pointer, pressed or not, busy or not; `onaction` is given the `id` of the one pressed, and the test helper presses it with `action`. Two icons join the list: `star` and `heart`. A player from before this shows the facts that are texts and leaves the rest out.
- **A plugin's window stays in place from one page to the next.** Opening a title in a plugin's section no longer makes its window shrink to a spinner and open again: it keeps its size and its title while the page loads, and the new page appears inside it, from its top. The way back from a title's page is now an arrow at the top of the window, left of the title, in view however far the page is scrolled, and Escape goes back as before. A plugin has nothing to change for it. A plugin's settings page, which has no such title line, keeps the button over the name.

### Improvements and fixes

- **Watch progress on the picture in a plugin's lists.** In a list, how much of a film or an episode was watched is drawn along the bottom edge of its picture instead of under its description, where it looked like an underline.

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
