---
"@frameplayer/plugin": minor
---

A film's variants can be subtitles

`FilmVariant.kind: 'subtitle'` lists a stream in the player's subtitle menu instead of the audio one: subtitles made for another release, or drawn into another stream's picture. `off: true` marks the stream with a clean picture, which the menu's Off then leads to. The subtitles the returned film names in `subtitle`, or its first, win over the viewer's earlier choice, and `subtitle: false` says they are in the picture. A player from before this lists every variant in the audio menu.
