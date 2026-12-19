---
"@frameplayer/plugin": minor
---

The plugin you are writing runs beside the released one

`fp-plugin dev` (`bun run dev`) now builds a copy of the plugin under an id of its own: `<id>.dev`, with "(Dev)" after its name and its sections' titles, in `dist/dev`. The player runs it next to the plugin you have installed, each with its own settings, sign-in and permissions, so you no longer remove the one to work on the other. `fp-plugin build` and `fp-plugin pack` keep your id and name, and `fp-plugin dev --same-id` does as before, in `dist/plugin`. If the player already runs your plugin from its folder, it asks once about the copy; remove the old entry in Settings → Plugins. A new plugin's README and its notes for an agent now say how to give viewers an install link.
