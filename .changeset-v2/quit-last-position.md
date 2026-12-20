---
"frameplayer": patch
---

Quitting with Cmd+Q tells a plugin's service where you stopped

On a Mac, quitting from the menu, from the Dock or with Cmd+Q while a plugin's film was playing left its service with an older position, and the film could stay marked as playing there for minutes. The service now hears where you stopped, as it does when you close the window. The player disappears at once and waits for the service for a second and a half at most.
