---
"frameplayer": minor
"@frameplayer/plugin": patch
---

Plugins reach a home server by its name

A plugin that connects to your own server takes its name on the home network, `http://nas:8096` or `http://media.local`, and no longer only its address in digits. The player looks the name up, shows which addresses it leads to and asks before the plugin may connect. If the name is not found, or leads out of your network, the plugin is told to ask for the address in digits.
