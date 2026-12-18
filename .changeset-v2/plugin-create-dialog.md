---
"@frameplayer/plugin": minor
---

Starting a plugin is a short dialog

`bun create @frameplayer/plugin` now works without a folder: it asks for the plugin's name, folder, author, id, description and where its films come from, checks each answer, shows them all and writes nothing before you agree. A folder named `frameplayer-plugin-archive`, the name now advised for a plugin's repository, gives a plugin called "Archive" rather than "Frameplayer plugin archive". For films on the viewer's own server, such as a media server at home, the new plugin already asks for the address and an access key. Every question has an option too, with `--author`, `--description`, `--host` and `--server` new.
