---
"frameplayer": minor
"@frameplayer/plugin": minor
---

Plugin films in a room: show the title, and open them with the same plugin

When you watch a plugin's film together, the player asks once per plugin whether the room may see what it is. If you agree, the others see the title and the length instead of "A hidden file", and where the plugin allows it they can open the film through their own copy of the plugin and their own account. The video's address is never sent. Your answer is in the plugin's settings. For plugin authors: mark a film with `shareable: true` when its `key` and `source` mean the same for every viewer and hold nothing private; a request made from a room comes to `open` with `room: true`.
