---
"frameplayer": patch
"@frameplayer/plugin": minor
---

A plugin's window stays in place from one page to the next

Opening a title in a plugin's section no longer makes its window shrink to a spinner and open again: it keeps its size and its title while the page loads, and the new page appears inside it, from its top. The way back of a title's page (`back` of `<fp-detail>`) is now an arrow in the window's head, left of the title, in view however far the page is scrolled; it answers `onback` as before, and so does Escape. A settings page, which has no such head, keeps the button over the name.
