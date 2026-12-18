---
"@frameplayer/plugin": minor
---

`onend` comes again when a page added no cards

`<fp-shelf>`, `<fp-grid>` and `<fp-list>` take a `page`: what you have read so far, such as the cursor for the next page. When it changes while the viewer is still near the end, `onend` comes again even though the number of cards is the same, once for each value. Without `page`, and in a player before this change, it comes once for each number of cards, as before.
