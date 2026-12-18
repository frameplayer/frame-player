---
"@frameplayer/plugin": minor
---

Starting a plugin is a short dialog

`bun create @frameplayer/plugin` now works without a folder: it asks for the plugin's name, folder, author, id, description and host, checks each answer, shows them all and writes nothing before you agree. A folder named `frameplayer-plugin-archive`, the name now advised for a plugin's repository, gives a plugin called "Archive" rather than "Frameplayer plugin archive". Every question has an option too, with `--author`, `--description` and `--host` new.
