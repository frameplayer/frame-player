---
"@frameplayer/plugin": patch
---

`player.open` answers with the session of the opening

The player has always answered `{ session }`, and the types said nothing came back. `player.open` is now typed `Promise<{ session: number }>`, and the number is the one every `playback` event of that opening carries, so two quick openings of one film can be told apart. A later opening has a higher number until the player is closed, and events may arrive before the answer does.
