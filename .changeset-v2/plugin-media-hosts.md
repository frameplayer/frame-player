---
"frameplayer": minor
"@frameplayer/plugin": minor
---

A plugin can play from servers its own code cannot reach

A plugin now lists the servers its video, subtitles and pictures come from (`mediaHosts` in plugin.json) apart from the ones its code connects to (`hosts`). The player loads from them, and the plugin's code is refused there. The question before a plugin is installed has a line of its own for them, as do the settings and the catalog, and an update that adds one asks again. Such a plugin needs no network permission to play a film. A player older than this ignores the list and cannot open those films.
