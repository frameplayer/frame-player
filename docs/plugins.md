# Plugins

Version 2 of the player (`src-skathi/`) can be extended by packages somebody else wrote. This file
is the reasoning behind how, and the reference a plugin's author writes against: the package, the
API (version 1), the pages a plugin can show. The rules that must not be broken while changing the
player are in [`rules/plugins.md`](rules/plugins.md).

Nothing in the player is written for a particular plugin. A media server's client, a catalogue of
some site, a feed: each is a package installed into the player, and the player knows it only by its
manifest.

## Where a plugin's code runs, and why there

A plugin is somebody else's code, so the first question was what it can reach. What the engine
(Skathi 0.12, JavaScriptCore) offers was read from its source and then measured in a build:

| Where | What it would give the plugin | Verdict |
|---|---|---|
| The page itself (`eval`, or a window of the page's) | Everything. A window of the page's is the same JavaScript context, and any code in it reaches every host module through one global (`__sk_native_module`): mpv's commands, the files, the torrents | Not an option |
| **A dedicated worker** | A JavaScript machine and a thread of its own, messages only, ended at will even in an endless loop. No host module and no element of the page. By birth, though, `fetch`, `XMLHttpRequest`, `WebSocket` to any address, IndexedDB, and the engine's own module table (`__sk_std`) | **Chosen**, with its globals stripped |
| `<iframe>` | The system's web view in a process of its own, a real sandbox. Needs the engine's `webview` feature, which this player does not build: it would bring back the web view version 2 exists to leave, and a plugin would look like a web page inside the player | Rejected |
| A JavaScript context made by the host (`skathi::js::Context`) | Nothing but the language, by construction. But the engine's own note says such a context cannot be torn down until the process ends, it has no timers or promises driven for it, and every native function costs a slot that is never given back | The fallback, had the worker not worked out |
| A process of its own | A real boundary, per system | Later, if ever: the protocol below is messages, so a plugin would not notice the move |

**The worker's globals are stripped before a plugin's code exists in it.** The worker's script is
the player's (`sandbox-boot.js`), the same for every plugin. It walks the global and its prototypes
and deletes every name that is not on a list of what may stay (the language's own objects, text
encoding, `URL`, timers, random numbers), checks that each is gone, and only then tells the page it
is ready; the plugin's code arrives in the next message and is evaluated there. A list of what
stays, not of what goes, so a global a later version of the engine adds is removed without anyone
knowing its name. A name that cannot be removed stops the worker with nothing of the plugin run.

Measured in the engine (0.12.0, macOS): a worker is born with 167 globals; all of them delete
except `location`, the worker's own `blob:` address, read-only, which reaches nothing and is the
one name the script accepts. Afterwards `fetch`, `XMLHttpRequest`, `WebSocket`, `__sk_std`,
`postMessage`, `importScripts` and `navigator` are `undefined` to the plugin by every way of asking
(the bare name, `globalThis`, `Function('return this')()`, an indirect `eval`), and a dynamic
`import()` of `skathi:os`, of a `data:` module and of an http address all fail: the production
runtime has no module loader.

The plugin's code is never spliced into the worker's script. An earlier draft appended it to the
boot text, which looks equivalent and is not: a function declaration at a script's top level is
hoisted before any statement runs, so a plugin could have replaced `Set` or `Reflect` before the
stripping used them.

**What this is and is not.** It takes away a plugin's ambient authority and makes what it may do
explicit; it holds against a plugin that is buggy or greedy, and against the plain ways of getting
out. It is not a boundary of the operating system: a flaw in the JavaScript engine is a flaw in
it. That is said to the viewer in the installation's own words ("a program somebody else wrote:
install only what you trust") rather than promised away.

## What a plugin shows

| How | Safe | One look | Work |
|---|---|---|---|
| The plugin draws in the page | No: the page's context | No | Little for the player, much for the author: the engine has no `innerHTML`, no shadow DOM, and its own gaps in CSS |
| The plugin draws in a web view | Yes | No: another engine, other fonts, no accent, a native view over the page's layers | Much |
| **The plugin describes, the player draws** | Yes | Yes | Once, for every plugin |

A plugin answers a request for a page with data in one of a few shapes, and the player draws it
with its own components, in its own look, with its own dialogs' keyboard and scrolling. A worker
cannot touch the page, so with the worker this is also the only way. The cost is that a plugin
cannot invent an interface; the shapes below are what a library of films needs, and a new shape is
added to the player once and serves every plugin.

## A package

A `.fpplugin` file is a zip of a folder; the folder itself is what the player keeps, as
`plugins/<id>/` in its data folder.

| File | What it is |
|---|---|
| `plugin.json` | The manifest |
| the script it names (`main.js`) | The plugin's code: one classic script, UTF-8, up to 4 MiB |
| `locales/<lang>.json` | The plugin's own words, one flat table per language; `en.json` is what every other falls back to |

Nothing else in a package is read or copied.

```json
{
  "manifest": 1,
  "id": "org.example.shelf",
  "name": "Shelf",
  "version": "1.0.0",
  "api": 1,
  "main": "main.js",
  "author": "Example",
  "description": "A shelf of films",
  "homepage": "https://example.org/shelf",
  "glyph": "M5 4.5h14v15H5zM5 9.5h14M9 4.5v5",
  "hosts": ["api.example.org", "*.cdn.example.org"],
  "userHosts": true,
  "sections": [{ "id": "library", "title": "Shelf", "search": true }],
  "settings": true
}
```

- `id`: 3 to 64 lower-case letters, digits, dots and hyphens. It is the plugin's folder and the
  name its secrets and its store are filed under.
- `api`: the version of the plugin API the code was written for (below).
- `hosts`: the hosts the plugin talks to, fixed by its author: public DNS names, with `*.` for
  every name under one, and `:port` for a port other than 443. HTTPS only.
- `userHosts`: the plugin talks to an address the viewer gives it (a server of their own). Each
  such address is granted by the viewer, one at a time.
- `sections`: the plugin's sections of the start screen (up to four). `search`: the player draws a
  search field over the section and asks the plugin for what it finds.
- `settings`: the plugin has settings of its own to show in Settings, Plugins.
- `glyph`: the plugin's own mark, as the path data of a line drawing in a 24 by 24 box (the `d`
  of an SVG path, up to 2048 characters, beginning with a move). The player draws it as it draws
  its own glyphs: one stroke of 1.8, round ends, no fill, in the colour of the text around it, on
  the section's button of the start screen, in Settings, Plugins, and on a card of the plugin's
  film that has no frame. A mark is not a picture: it has no colour of its own, and whatever it
  draws outside its box is cut. Without one the player's own glyph stands for it.

A locale file may name the plugin and its sections in its language: `manifest.name`,
`manifest.description`, `section.<id>`. These are read from the package, so the player lists a
plugin and its sections without running it.

## The API, version 1

A plugin's script sees the language and one object, `fp`. It registers its handlers once:

```js
fp.register({
  async start() {},                 // before the first request: read the store, check the sign-in
  async view(ctx) {},               // ctx: { route, section, reload } -> a view
  async action(ctx) {},             // ctx: { id, data, values, route, section } -> an action's answer
  async search(ctx) {},             // ctx: { section, query, reload } -> a view
  async settings() {},              // -> a form
  async open(ctx) {},               // ctx: { key }: play this film of yours again (a card of the start screen)
  async playback(event) {},         // what a film this plugin opened is doing
  localeChanged() {},
});
```

| Call | What it does |
|---|---|
| `fp.api`, `fp.id`, `fp.app.name`, `fp.app.version` | The API's version, the plugin's id, the player |
| `fp.locale`, `fp.t(key, params)` | The interface's language (`ru`, `en`, `zh`), and a text of the plugin's own in it: `locales/<lang>.json`, then `en.json`, then the key; `{name}` is filled from `params` |
| `fp.net.fetch(url, { method, headers, body, timeoutMs })` | A request, made by the player. Answers `{ ok, status, url, headers, text, json() }`. Refused for an address the plugin may not reach; a redirect is followed only inside what it may reach. Text answers up to 8 MiB, a body up to 1 MiB, 30 s unless said otherwise |
| `fp.net.requestOrigin(url)` | Asks the viewer to let the plugin reach an address they gave it (`userHosts`). True once granted. Only in the wake of the viewer's own press in the plugin's interface |
| `fp.net.origins()` | The addresses granted so far |
| `fp.net.allowed(url)` | Whether a request to this address would be made now. The viewer can revoke a granted address at any time (Settings, Plugins, "Network access"): a plugin that asks before it makes a page can say so in its own words and offer `requestOrigin` again from a button, in place of a request that fails |
| `fp.storage.get(key)` / `set(key, value)` / `remove(key)` | The plugin's own store: JSON values, 1 MiB in all |
| `fp.secrets.get(key)` / `set(key, value)` / `remove(key)` | Secrets in the system's store (the macOS keychain, the Windows Credential Manager): a token, never in the store above |
| `fp.player.open({ key, url, title, startAt, headers, audioTrack, subtitleTrack })` | Plays a film. `key` is the plugin's own name for it, told back with every event; `url` an address the plugin may reach; `startAt` seconds; `headers` sent with every request for the film; the tracks by their place among the file's audio or subtitle tracks, from 1, `subtitleTrack: false` for none. Answers `{ session }`. Only in the wake of the viewer's press, or to follow a film of the plugin's own that has just ended |
| `fp.player.capabilities()` | What this build decodes: `{ video, audio, subtitle }`, FFmpeg's codec names |
| `fp.catalog.open({ title, originalTitle, year, kind })` | Sends the viewer to the player's own catalog, at the title the plugin names: for a plugin that knows what there is to watch and not where from (a list kept on some site). `title` is the name in the viewer's language or the only one known, `originalTitle` the name it was made under, `kind` `movie` or `tv` when the plugin knows which; at least one name. The catalog looks the names up as it does the viewer's own words and comes up on the page of the title whose name and year are these; when none is, it comes up on what it found, for the viewer to pick from. The call waits while the title is looked up (the viewer's press shows as pending), up to 15 s. Answers `true` once the catalog is up, `false` when the viewer has it switched off (the player says so itself). Nothing of what was found or chosen comes back. Only in the wake of the viewer's press, with the plugin's section on screen |
| `fp.ui.refresh()`, `fp.ui.navigate(route)`, `fp.ui.back()`, `fp.ui.toast(text)` | The plugin's section, while it is on screen |
| `fp.log(...)`, `console.*` | The plugin's own log, shown in Settings, Plugins ("Copy its log") |

**`playback(event)`**: `{ type, session, key, position, duration, paused }`, seconds. `started`
(with the place it starts at), `progress` (every ten seconds and after a jump), `paused`,
`resumed`, `ended` (the end of the film was reached), `stopped` (the film was left, with the place
it was left at). A handler may return a promise: on the way out of the player `stopped` is waited
for, briefly, so the last position reaches the plugin's server. A plugin hears of its own films
and of nothing else the viewer watches.

**`open({ key })`**: a film the plugin played is a card of the player's own "Continue watching"
and "Recently watched" while the plugin is on (below, "Privacy"). A press on that card asks the
plugin to play the film again by the `key` it gave to `fp.player.open`: the handler finds where
the film is today and calls `fp.player.open` as it would from its own page (the press is the
viewer's gesture). A plugin without the handler, or one that throws (not signed in, the film is
gone), leaves the card saying it could not be opened. So a `key` should be what the plugin can
find the film by on another day, not something of one session.

### Pages

A route is the plugin's own name for a page (up to 512 characters); a section opens on `home`.
The player keeps the stack of pages and asks for a page again whenever it is entered.

A page that shows something (shelves, a grid, a list, a title) has the player's **Refresh** in its
bar. Pressed, the page is asked for again with `reload: true` in `ctx` (of `view`, or of `search` for
what a search found), and stays on screen until the answer: a plugin that keeps what it read (to show
it at once the next time) asks its source again then, and one that always asks needs to do nothing.
A plugin can also draw its section's page again by itself (`fp.ui.refresh()`), when something it
asked for behind the page has come.

| `kind` | Fields |
|---|---|
| `shelves` | `title`, `shelves: [{ title, shape, items: [card], more, limit }]`. A shelf shows one row, or with `limit` up to that many cards in whole rows (ten at five across is two rows, at four across two rows of four); `more` is the route of the whole list, behind "All". Without `more`, "All" unfolds the cards the shelf was given |
| `grid` | `title`, `shape`, `items: [card]`, `more`: the route of the next part, a `grid` whose cards are added under these |
| `list` | `title`, `numbered`, `items: [entry]`, `more`: the route of the next part, a `list` whose entries are added under these. Entries stand one under another, each with its picture and everything said of it; `numbered` shows each one's place. The viewer can switch a list to cards (each entry's picture, `title` and `subtitle`, as a grid is drawn) and back: the player's control, remembered per section, and the plugin is not told |
| `detail` | `title`, `subtitle`, `meta: [text]`, `overview`, `poster`, `progress`, `buttons`, `pickers: [{ id, label, value, options: [{ value, label }] }]`, `tabs: [{ label, route, selected }]`, `rowsTitle`, `rows: [row]`, `shelves` |
| `form` | `title`, `text`, `fields: [{ id, type, label, value, placeholder, hint, options }]`, `buttons`, `error`. `type`: `text`, `password`, `address`, `switch`, `select`, `note`, `code` |
| `message` | `title`, `text`, `buttons` |

- A **card**: `title`, `subtitle`, `image`, `progress` (0 to 1), `badge` (over the picture's
  top-left corner), `corner: { text, tone }` (a few characters over its top-right corner, a score,
  in the colour of its `tone` as a fact's value is), `watched`, and what a press does: `route` (go
  there) or `action: { id, data }` (ask the plugin).
- A **row** (an episode): a card's fields and `text`.
- An **entry** (a title in a list): a card's fields (its `corner` drawn only when the list is drawn
  as cards: a row says it among its facts), `lines: [text]` (up to four lines of plain
  facts under the names: the genres and the length, where it is from and by whom) and
  `facts: [{ label, value, tone }]` (up to six named values: a score somewhere, a count). The
  player draws them in one line under the entry's lines, each as its name and its value side by
  side at its own width; a fact without a `value` is not drawn, so a score that is not known is
  left out rather than shown as a dash. `tone` is how the value reads on its own scale, `good`,
  `fair` or `poor`: the player's colour for each, and none without it. A plugin does not write the
  colon between a name and a value.
- A **button**: `label`, `action`, `style` (`primary`, `plain`, `danger`).
- A form's `code` field is a code the viewer carries to another device or page, drawn large; the
  player puts its own "Copy the code" under it. A plugin cannot write to the clipboard itself.
- In Settings, Plugins a form's note and its buttons stand in one row: the words at the left, the
  buttons opposite them.
- `shape`: `poster` (2:3) or `wide` (16:9).
- A title's `meta` is a list of facts (the year, the genres, the running time), each its own
  entry: the player draws them as one line with a dot between, as its own catalog does, so no
  entry carries a separator and a list inside one entry (the genres) is joined by the plugin.
- A **picker** (and a form's `select`) is a button showing the chosen option; its options open as
  a menu over the page, hung from the button, with the chosen one marked.
- A picture is an address the plugin may reach; any other is not drawn.
- A **tab** replaces the page with another (a season for a season).
- An answer carries up to 200 cards or entries; a longer list goes on behind `more`, up to 2000.
- What the viewer set on a page (a form's fields, a title's pickers) goes with every action of
  that page as `values`, by id.

An action answers `{ navigate, replace, back, refresh, view, toast }`, any of them: a route to go
to, a route to put in this page's place, one page back, this page asked for again, a view to show
in this page's place (a form with its error), a line said to the viewer. Or nothing.

Everything a plugin answers is read field by field and cut to a length and a count; a field the
player does not know is ignored, and a `kind` it does not know is said as "this page needs a newer
version of the player".

## Versions

A plugin names one number, `api`. The player speaks a range of them (`PLUGIN_API_OLDEST` to
`PLUGIN_API`, `lib/plugins/api.ts`); a plugin outside it stays in the list with the reason ("the
plugin needs an update", "needs a newer player") and is not started, with its settings and its
sign-in kept.

Inside one version the API only grows: a new call, a new optional field, a new kind of page. An
older player answers a call it lacks with a refusal the plugin can catch ("… is not in this version
of the player"), ignores a field it does not know and names a page it cannot draw as such; a newer
player keeps answering everything version 1 had. So a player update does not break a plugin. A
change that cannot be made that way is a new version, and the player then speaks both for as long
as plugins written for the old one are about.

`contract.test.ts` holds version 1: a plugin as an author would write one, run in the real boot
script, using every part of the API. A change that breaks one of its expectations needs a new
version, not an edit of the test.

## Installing, updating, removing

- **Installing** is Settings, Plugins, "Choose a file…". The player reads the package and shows
  what it is before anything is kept: its name, author and version, and the addresses it will
  connect to. It is installed switched off; the viewer switches it on.
- A folder put into `plugins/` by hand is listed too, not agreed to: switching it on shows the
  same sheet first.
- **Consent is for exact files.** The player keeps the hash of the package the viewer agreed to
  (SHA-256 over every file's name, length and bytes). Files that are no longer those are not run
  until they are agreed to again.
- **Updating** is installing a newer package over the old one: the sheet names the addresses the
  update adds. The switch, the store, the secrets and the granted addresses stay.
- **Removing** takes the package, the store, the secrets and the grants.
- A plugin **starts** when something of its own is first wanted (its section opened, its settings,
  a film of its own), never with the player: a plugin that is on and not used makes no request.
- There is no signature, no catalogue of plugins and no update by itself in this version.

## Privacy

- **Of a plugin's film the player keeps a card, and never its address.** The card of "Continue
  watching" and "Recently watched" is filed under a reference, `plugin://<plugin id>/<key>`, with
  the film's title, the place it was left at and a frame (the frame behind the switch for links'
  posters). The address the film played from, which is often a server of the viewer's own with a
  key in it, is written nowhere: not in the history, the title cache, the track choices or the
  update's resume snapshot. A room of "watching together" is told only that something plays, and
  the player's casting already refuses a network source. The card follows the history's own
  switch and "Forget"; it is shown only while its plugin is on (switched off, its cards leave the
  lists and come back with it), and removing the plugin deletes them. Where the film resumes from
  is still the plugin's to say (`startAt`), from its own server.
- **A plugin is told about its own films and nothing else**: not what else is watched, not a file
  name, not the machine's or the user's name.
- **The issue report** says which plugins are on, by id and version, and nothing a plugin said or
  showed: its own log is not in it, and its server is taken out by name as well as by shape.
- Pictures a plugin shows are fetched by the page and kept in the engine's ordinary picture
  cache, as the catalogue's posters are.

## Driving a run

`plugin:` steps of `FPUI_GLASS_SEQ` (`src-skathi/app/src/dev/seq.ts`) drive plugins in process,
each answered with a `[plugin-seq]` line: `install=<path>`, `open=<id>/<section>`,
`type=<field>=<text>`, `answer=yes|no`, `go=<route>`, `search=<words>`, `close`, `plog=<id>`,
`log` (which also lists the start screen's cards that are a plugin's films, and says whether an
address reached the history's stores). A press on a page is `clicktext:` on the page's own classes (`.pv-card`, `.pv-row`,
`.pv-entry`, `.pv-buttons button`). Where a press of a plugin's raised the catalog, `clog` says
what it is showing (`direct=true`: opened at the named title).

## Not there yet

A row of a plugin's own shelves on the home screen itself; the next episode starting by itself; a
plugin's tracks in the player's track menus while the server converts a stream; subtitles that are
separate files; signed packages and a catalogue to install from.
