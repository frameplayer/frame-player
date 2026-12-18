---
"@frameplayer/plugin": minor
---

The viewer comes back to the card they opened

Give an `<fp-card>` an `id`, your own name for the film, and the player brings the viewer back to it when they return from the `<fp-detail>` it opened: the list is scrolled to where it was and the card has the keyboard. `onback` now comes from Escape too, and counts as the viewer's press. A player before this change ignores `id`.
