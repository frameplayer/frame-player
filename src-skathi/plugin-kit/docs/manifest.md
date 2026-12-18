# The manifest

`plugin.json` says who the plugin is, what it may reach and what it shows. `fp-plugin validate` checks it as the
player does (`lib/manifest.mjs`), and a field the player does not know is a warning.

```json
{
  "id": "example.media-server",
  "name": "My media server",
  "version": "0.1.0",
  "description": "An example: a personal media server, at an address the viewer gives.",
  "api": 1,
  "userHosts": true,
  "permissions": [
    { "name": "net", "reason": "why.net" },
    { "name": "storage" },
    { "name": "secrets", "reason": "why.secrets" },
    { "name": "player.open" },
    { "name": "playback", "reason": "why.playback", "optional": true },
    { "name": "toast" }
  ],
  "sections": [{ "id": "library", "title": "My server", "search": true }],
  "settings": true
}
```

## The fields

| Field | | What it is |
|---|---|---|
| `id` | required | 3 to 64 lower-case letters and digits, with single dots and hyphens between them: `example.archive`. It never changes: the player keeps the plugin's data under it. |
| `name` | required | Up to 60 characters. |
| `version` | required | A version like `1.2.3`, pre-release and build parts allowed. A lower one never replaces the one installed. |
| `api` | required | `1`. |
| `permissions` | required | A list, an empty one when there are none. Below. |
| `author` | | Up to 80 characters. |
| `description` | | Up to 300 characters, shown on the consent sheet and the catalog's card. |
| `hosts` | | Up to 16 public host names the plugin reaches: `api.example.com`, `*.example.com` for what is under it, `h.example.com:8443`. The name alone, never `https://` or a path. |
| `mediaHosts` | | Up to 16 host names, spelled as `hosts`, that the player alone loads from: films, subtitles, pictures. The plugin's `fetch` does not reach them. Below. |
| `userHosts` | | `true`: the plugin may ask the viewer for addresses they give (`requestOrigin`), a server at home among them. |
| `sections` | | Up to 4 sections on the start screen: `id` (1 to 32 lower-case letters, digits and hyphens), `title` (up to 40 characters) and `search` (`true`: the section has a search field, and its plugin's `search` component stands in the player's own search). |
| `settings` | | `true`: the plugin has a page in the player's settings (`src/Settings.svelte`, or `settings` of `src/plugin.ts`). |
| `glyph` | | The plugin's mark beside its name: the path data (`d`) of a line drawing in a 24 by 24 box, beginning with `M`, up to 2048 characters, drawn with the player's stroke and no fill. |
| `icon` | | The plugin's mark in colour, in the place of the glyph: the path of a PNG in the plugin's folder, like `icon.png`. Below. |
| `accent` | | The plugin's own colour, `#` and six hex digits: `#22b8c9`. Below. |

`hosts` are public names: a name under `.example`, `.local`, `.lan`, `.internal`, `.home`, `.test` and the like is
refused, and so is `http://` outside `fp-plugin dev`. An address on the viewer's own network is theirs to give, with
`"userHosts": true` and `requestOrigin()` in the code.

### `icon` and `accent`

```json
{
  "glyph": "M4 5h16v14H4zM10 9.5v5l4.5-2.5z",
  "icon": "icon.png",
  "accent": "#22b8c9"
}
```

- **`icon`** is a square PNG, 64 to 512 pixels a side and at most 32 KiB, not animated. 128 by 128 is enough: the
  player draws it at about 30. The file is in the plugin's folder, not above it and not behind a link. The build puts the
  picture into the package's `plugin.json`, so no other file goes into the package. Leave its ground see-through: it
  stands on a tile, and the player is dark.
- **`accent`** colours that tile, thinly. A colour too near the player's dark sheet (a contrast under 3 to 1 with
  `#1d1d23`) is a warning of `fp-plugin`, and is not taken into the catalog.
- On the plugin's page at frameplayer.app the Install button takes the accent too. Its words are always white, so a light
  colour is darkened there until they can be read, and one that would stop looking like itself (a bright yellow) gives
  way to the player's own violet; the tile keeps the colour as you wrote it. The player's own buttons never take it: none
  of the answers to its question about a plugin is made to stand out.
- **Give a `glyph` as well.** A player older than these fields draws only that, and so does every place that has one
  colour.
- Whose logo it may be is in [the catalog's policy](../../../plugins/README.md), "Whose logo it is". In short: your own drawing, unless the
  service lets you use its mark.

### `hosts` and `mediaHosts`

Name a server in the list that says what you do with it:

| | `fetch` in the code | The film and all its playlist names, subtitle files, redirects, pictures |
|---|---|---|
| `hosts` | yes | yes |
| `mediaHosts` | no | yes |
| in both | yes | yes |

A service whose lists come from one server and whose video comes from another needs `fetch` for the first alone:

```json
{
  "hosts": ["api.example.com"],
  "mediaHosts": ["video.example.com", "*.cdn.example.com"],
  "permissions": [{ "name": "net" }, { "name": "player.open" }]
}
```

- `mediaHosts` needs something to load for: the permission `player.open`, a section or `"settings": true`. It needs no
  `net`, and does not stand in for `hosts` beside it: a plugin whose list of films is in its own code plays them with
  `mediaHosts` and no `fetch` at all.
- The viewer reads it as a line of its own, "Plays video and shows pictures from servers", with the hosts under it. A
  name moved from `mediaHosts` to `hosts` in an update is asked about again; the other way is not, unless the viewer had refused
  `net`: the player could not load from it then, and now can.
- It is no permission and has no switch. When `net` is optional and the viewer does not allow it, `hosts` are gone for
  the code and the player alike, and `mediaHosts` stay.
- A player older than this field ignores it, and says nothing as it installs the plugin: a film there fails as one at
  an address the plugin may not reach. Catch the refusal of `player.open`, and say that the player needs an update;
  a playlist on one of `hosts` whose parts are on a media host opens there and stops, and no refusal comes. A plugin
  installed there is shown as not agreed to once the player knows the field, until the viewer switches it on again.

## Permissions

Each entry is `{ "name": …, "reason"?: …, "optional"?: … }`. `reason` is the key of a text in `locales/`: the viewer
reads it before agreeing, so write why the plugin needs it in words they understand. Ask for a permission only when the
code needs it.

| Permission | What it gives |
|---|---|
| `net` | `fetch`, to `hosts` and to the addresses the viewer allowed. It goes with `hosts` or `userHosts`, and they with it. |
| `storage` | `storage.get`, `set`, `remove`, `all`: up to 1 MiB on this computer. |
| `storage.synced` | The same of `storage.synced`: up to 64 KiB that may follow the viewer. |
| `secrets` | `secrets.get`, `set`, `remove`: the system's keychain, up to 2 KiB each. |
| `player.open` | `player.open` and `player.capabilities`. |
| `playback` | The `playback` export hears what is watched. |
| `catalog.open` | `catalog.open`. |
| `toast` | `toast`. |
| `image` | The module `skathi:image`. It cannot be optional. |
| `browser` | `app.openExternal`. |

**An optional permission** (`"optional": true`) starts off: the viewer may switch it on as they install or update the
plugin, or later in the settings, and take it back at any time. Until they allow it, its calls are rejected promises
and everything else works: catch them.

An update that asks for more than was agreed shows the viewer what it adds before it is installed.

## Words: `locales/`

One flat JSON table per language, named by the language: `en.json`, `ru.json`, `pt-BR.json`. `en.json` is required
once there is any: it is what a viewer whose language the plugin lacks reads. Up to 32 languages, 2000 texts each, a
key up to 100 bytes and a text up to 2000 characters. A key missing in one language is a warning, and English is shown
in its place.

`t('key')` reads them in the code. The manifest's own words can be translated too:

| Key | Stands for |
|---|---|
| `manifest.name` | `name` |
| `manifest.description` | `description` |
| `section.<id>` | that section's `title` |

## Where the code goes

`src/plugin.ts` (or `.js`), when there is one, is the plugin: it exports `definePlugin({ … })` with its sections,
settings, search, `open`, `playback` and `start` ([The API](api.md)). Without it the build puts the plugin together
from the components by their names:

| File | Is |
|---|---|
| `src/sections/<id>.svelte` | the section `<id>`; `src/Section.svelte` for every section without its own |
| `src/Settings.svelte` | the settings page, with `"settings": true` |
| `src/Search.svelte` | what the player's search shows |
