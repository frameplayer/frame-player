---
"frameplayer": patch
---

On Windows the player no longer crashes as it closes with a film open

Closing the window while a film was open could end the player with an error instead of a normal exit, sometimes on every close. Nothing was lost by it, but Windows kept a record of a crash.
