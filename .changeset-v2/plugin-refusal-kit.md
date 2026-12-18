---
"@frameplayer/plugin": minor
---

`open` can say why there is no film

`Plugin.open` may return a `Refusal`: `{ refused: 'sign-in' | 'no-access' | 'no-variant' | 'unavailable' | 'network' }`, which the player says in the viewer's language, and an `action` for its one button: your settings, a section of yours at a `route`, or the same request again.
