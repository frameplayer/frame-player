---
"frameplayer": minor
"@frameplayer/plugin": minor
---

Developer mode for plugins: `bun run dev` shows up in the player by itself

Switch on Settings → Plugins → Developer mode once, and the player picks up every `bun run dev` on the computer: it asks once whether to run the plugin from its folder, then loads each new build by itself, redrawing an open section in place. No more pointing the player at `dist/plugin` and switching the plugin off and on after a change. `fp-plugin dev --no-link` keeps a build to itself.
