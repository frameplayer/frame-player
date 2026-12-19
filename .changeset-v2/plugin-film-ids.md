---
"@frameplayer/plugin": minor
---

Say which title a film is, and the Skip button finds its opening

`Film.ids` takes the numbers your service has for a title in the public catalogs (`mal`, `anilist`, `anidb`, `tmdb`, `imdb`) with its `episode`, and its `season` for a series on TMDB or IMDb. Where you give no `skip` and the player's own search finds nothing, the Skip button then offers the opening, the recap and the credits other viewers marked. One of the first three, or `imdb`, is enough; `tmdb` alone finds only an anime's episode, and an AniDB number that a season shares with its later part finds nothing by itself. The player looks in databases it keeps on the viewer's computer, so the ids are sent nowhere. A player from before this ignores the field. The documentation and the kit's instructions for agents now say what a plugin with series should give, and why.
