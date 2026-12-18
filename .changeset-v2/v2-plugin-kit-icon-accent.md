---
"@frameplayer/plugin": minor
---

A plugin can have a coloured icon and a colour of its own

`"icon": "icon.png"` in `plugin.json` names a square PNG in the plugin's folder (64 to 512 pixels a side, at most 32 KiB, not animated), and `"accent": "#22b8c9"` its colour. The player draws the icon in the place of the glyph, on a tile tinted with the accent, and so does the catalog, where the Install button of the plugin's page takes the accent too, darkened where white words need it. The build puts the picture into the package's `plugin.json`, `fp-plugin dev` builds again when it changes, and `fp-plugin catalog fill` writes it beside the entry. Keep the `glyph`: players from before this, and places with one colour, draw that. The catalog's policy now says when an icon may be a service's own logo.
