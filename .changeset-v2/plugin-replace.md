---
"@frameplayer/plugin": minor
---

Several streams of one film, and replacing the one that plays

`Film.variants` lists a film's translations or cuts that are streams of their own, and `Film.variant` says which one plays: the player's audio menu offers them and calls `open` with `variant` when the viewer chooses. `player.replace(session, film)` puts another stream in the place of your own one that plays, when an address expired or a server stopped answering. Place, pause, queue and the viewer's tracks are kept, and the `stopped` and `started` of the two sessions name each other in `replacedBy` and `replaces`.
