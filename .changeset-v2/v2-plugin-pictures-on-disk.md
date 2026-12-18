---
"frameplayer": patch
---

Pictures in a plugin's pages are kept between runs

Posters and backdrops a plugin showed are kept in the player's cache folder, so they are drawn at once the next time the player starts instead of being fetched again. A picture nobody looked at for 90 days goes, and all of them together stay under 512 MB; removing a plugin removes its pictures.
