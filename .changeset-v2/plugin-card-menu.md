---
"@frameplayer/plugin": minor
---

A card can have a menu of its own

`<fp-card menu={[{ id: 'site', label: 'Open on the site', icon: 'external' }]} onmenu={({ id }) => …}>` puts up to eight rows of yours into the player's own menu. The card gets a “…” button that opens it, and a right click does too, as do a Control-click on a Mac and the menu key or Shift+F10 from the keyboard. Each row has an `id` your handler is given and a `label`, and an `icon` or a `glyph` if you like. A choice is the viewer's press, so `app.openExternal` may answer it with the film's page on your service's site. A card without `onmenu`, or a disabled one, has no button and no menu, and a player from before this opens none. In a test, `page.menu(card, id)` chooses a row.
