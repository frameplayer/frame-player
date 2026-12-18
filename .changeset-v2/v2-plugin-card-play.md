---
"@frameplayer/plugin": minor
---

A card can have a play button

Listen for `play` on an `<fp-card>` (`onplay`) and the player draws a round see-through play button in the middle of its picture, in a shelf or a grid. A press on the button is `play`, anywhere else on the card still `press`; from the keyboard, Tab goes from the card to its button. It is the viewer's press as any other, so `player.open` may follow it: a "Continue watching" card can open the film's page and play from its button, as media servers' own apps do. Give `onplay` only to the cards that play: an `onplay` attribute is a listener even when its value is empty. A player from before this draws no button, and the card is only pressed.
