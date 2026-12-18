---
"frameplayer": patch
"@frameplayer/plugin": minor
---

A plugin's window stays in place from one page to the next

Opening a title in a plugin's section no longer makes its window shrink to a spinner and open again: it keeps its size and its title while the page loads, and the new page appears inside it, from its top. The way back from a title's page is now an arrow at the top of the window, left of the title, in view however far the page is scrolled, and Escape goes back as before. A plugin has nothing to change for it. A plugin's settings page, which has no such title line, keeps the button over the name.
