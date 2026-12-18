---
"@frameplayer/plugin": minor
---

A card can fetch the pictures of the page it opens

`<fp-card prefetch={[poster, backdrop]}>` names up to three pictures of the page the card opens. The player fetches them in the background a moment after the card comes into view and keeps them, so the page is drawn whole when it opens. Give them by the same addresses that page uses. A player from before this ignores it.
