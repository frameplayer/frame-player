---
"@frameplayer/plugin": minor
---

A title's page has coloured ratings, a watched line and its own small buttons

A fact of `<fp-detail>` may be a mark, as a card's: `{ text: '7.7', icon: 'star' }` or `{ text: '95%', tone: 'ok' }`, and a mark takes `icon`, an icon of the player, beside `glyph`. `progress` draws how much was watched along the bottom edge of the poster, and `watched` the tick a card has. `actions` puts up to five round icon buttons at the end of the title's line (watched, a favourite, a list), each with its label under the pointer, pressed or not, busy or not; `onaction` is given the `id` of the one pressed, and the test helper presses it with `action`. Two icons join the list: `star` and `heart`. A player from before this shows the facts that are texts and leaves the rest out.
