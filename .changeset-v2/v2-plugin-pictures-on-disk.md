---
"frameplayer": patch
---

Pictures in a plugin's pages are kept between runs

Posters and backdrops of a plugin's pages, those fetched ahead of the scroll included, are kept in the player's cache folder. For an hour after they came they are drawn as they are; after that the player only asks their server whether they changed, and draws the kept one while the server cannot answer, for up to 30 days. A picture the server no longer gives is deleted. Nothing is kept while the history is off, clearing the history deletes them, and removing a plugin removes its pictures. All of them together stay under 512 MB, and one not looked at for 90 days goes.
