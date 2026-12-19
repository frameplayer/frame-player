---
"@frameplayer/plugin": minor
---

A button's tip, a large icon button, and an icon for starting over

`<fp-button tip="1 h 25 min left">` shows a few words under the pointer, for what a button with words leaves unsaid, such as how much is left of what it resumes. `<fp-button size="l" icon=… label=…>` draws an icon alone large, as tall as the buttons with words beside it; with `kind="primary"` it is round and filled like what is left of a resume button, for starting over beside it. The icons gain `start` (to the beginning). A player from before this shows no tip and draws the icon at its usual size. It does not know `start`: a button of that icon alone is empty there and a title's action with it is left out, so give a `glyph` in its place where older players matter.
