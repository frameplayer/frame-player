---
"@frameplayer/plugin": minor
---

A card can fetch the pictures of the page it opens

`<fp-card prefetch={[poster, backdrop]}>` names up to three pictures of the page the card opens, by the addresses that page uses. While the card is in sight and nothing on screen is still loading, the player fetches them in the background, a few at a time for all cards, so they may already be there when the page opens. It is a help, not a promise. A player from before this ignores it.
