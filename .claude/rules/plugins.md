---
paths:
  - "src-skathi/src/plugins/**"
  - "src-skathi/src/plugins_module.rs"
  - "src-skathi/app/src/host/plugins.ts"
  - "src-skathi/app/src/lib/plugins/**"
  - "src-skathi/app/src/lib/components/plugins/**"
  - "src-skathi/app/src/lib/components/PluginAskDialog.svelte"
  - "src-skathi/app/src/lib/components/settings/PluginsTab.svelte"
---

# plugins — the short form

The short form of [`docs/rules/plugins.md`](../../docs/rules/plugins.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Version 2 only.** Plugins are version 2's (`src-skathi/`); version 1 has none.

## Modules

| Path | What lives there |
|---|---|
| `src-skathi/src/plugins/` | The host's half: `manifest.rs` (`plugin.json`, every field held to a shape), `package.rs` (a `.fpplugin` zip or a folder, cut to the files the player reads, hashed, written), `state.rs` (the viewer's decisions: on, the approved hash and hosts, granted addresses, secret names), `net.rs` (a plugin's requests and what it may reach), `mod.rs` (`Store`: list, inspect, install, switch, remove, the plugin's store and secrets, what the build decodes), `access-vectors.txt` (the cases both implementations of "may reach" are held to) |
| `src-skathi/src/plugins_module.rs` + `app/src/host/plugins.ts` | `native:plugins` and the page's typed way to it |
| `app/src/lib/plugins/` | The page's half: `sandbox-boot.js` (the worker's whole script) and `sandbox.ts`; `protocol.ts` (the messages, checked); `session.ts` (one running plugin: requests, events, every wait bounded); `runtime.svelte.ts` (the list, installing and switching, the questions, the API's methods); `views.ts` (a plugin's pages, cleaned); `section.svelte.ts` (the open section's stack); `titles.ts` (a title a plugin names for the catalog, which `lib/catalog-match.ts` finds among the catalog's answers); `playback.svelte.ts`, `sources.ts`, `mpv-options.ts` (a plugin's film: opened, its address kept private and its card filed under a reference, reported to its plugin); `origin.ts` (the page's copy of "may reach"); `api.ts` (the API's version, a plugin's standing and words); `layout.ts`; `test-sandbox.ts` and `contract.test.ts` (version 1, held by a plugin written against it) |
| `app/src/lib/components/plugins/`, `PluginAskDialog.svelte`, `settings/PluginsTab.svelte` | The section's sheet and its pages (`PluginSection`, `PluginViewBody`), a plugin's own settings (`PluginSettings`), the question dialog, the settings' list |

## Rules

- **Nothing in the player is written for a particular plugin.** The player knows a plugin by its manifest and by nothing else: no plugin's id, name or host is in the player's code, its tests or its documents, and the fixtures are made up (`org.example.*`, `api.example.com`, a loopback server). → [plugins](../../docs/rules/plugins.md)
- **A plugin's code runs in a worker whose globals are stripped first, and nowhere else.** `lib/plugins/sandbox-boot.js` is the worker's whole script: it deletes every global that is not on its list of what may stay (`ALLOW`), on the global and on its prototypes, checks each is gone, and only then says it is ready; the plugin's code arrives in the next message and is evaluated there. → [plugins](../../docs/rules/plugins.md)
- **Nothing a worker sends is believed.** `readMessage` (`lib/plugins/protocol.ts`) is the only door: text of a bounded size, parsed, one of six shapes, each field copied out by name; anything else is dropped unread. → [plugins](../../docs/rules/plugins.md)
- **A plugin that is off does nothing, on either side.** It has no worker, so no code, timer or request of its own exists; and the host refuses every call made for it (`Store::active`, `src-skathi/src/plugins/mod.rs`): its code is not handed out, no request is made, its store is not read, no secret is fetched. → [plugins](../../docs/rules/plugins.md)
- **What a plugin may reach is the host's record, and consent is for exact files.** `plugins/state.json` keeps, per plugin, whether it is on, the hash of the package the viewer agreed to (SHA-256 over every file's name, length and bytes, `Package::hash`), the hosts that package named, the addresses the viewer granted and the names of its secrets; a request is answered from that record alone (`Access::check`, `net.rs`). → [plugins](../../docs/rules/plugins.md)
- **A question about a plugin is asked in the player's words, and only in the wake of the viewer's own press.** `PluginAskDialog` asks three things (install this package, switch on these files, let this plugin reach this address); the plugin supplies its name, its author and the address, shown as what they are, and every sentence around them is the dictionaries'. → [plugins](../../docs/rules/plugins.md)
- **A plugin describes its pages, and the player draws them.** `cleanView` (`lib/plugins/views.ts`) is the only way a plugin's answer reaches a component: it copies out the fields it knows, each cut to a length and a count, drops a picture whose address the plugin may not reach, and turns a kind it does not know into `unsupported`. A plugin's mark is path data (`glyph`), drawn by the page's own glyph component in its stroke and colour: a package carries no picture. → [plugins](../../docs/rules/plugins.md)
- **A plugin may send the viewer to the player's own catalog, and hears nothing back from it.** `fp.catalog.open` names a title (`readNamedTitle`, `lib/plugins/titles.ts`) and the catalog is raised at it (`openNamedTitle`, `lib/catalog.svelte.ts`): looked up as the viewer's own words are, so only in the wake of their press on the plugin's page on screen and only while the catalog's switch is on, and opened only when an answer is that title by its name and year (`matchNamed`, `lib/catalog-match.ts`), never the first answer on trust. The panel comes up once the lookup has its answer, on the title's page, never on a flash of its search; the press shows as pending until then. The catalog stands in the section's place (`Dialogs.svelte`), and the section comes back scrolled to where it was. → [plugins](../../docs/rules/plugins.md)
- **Of a plugin's film the player keeps a card under a reference, never its address, and only its plugin hears of it.** `isPrivatePath` answers yes for the address of a film a plugin opened (`lib/plugins/sources.ts`), which keeps the address out of every store, every room and every television's title at once. The one thing kept is the film's card of "Continue watching" and "Recently watched": `persistPosition` files its place, title and frame under `plugin://<plugin id>/<key>` (`pluginRef`), a card made from it is opened by asking the plugin (`open` of `fp.register`), and the cards are shown only while their plugin is on and deleted with it. → [plugins](../../docs/rules/plugins.md)
- **The plugin API has a version, and inside one it only grows.** `PLUGIN_API_OLDEST` to `PLUGIN_API` (`lib/plugins/api.ts`) is what the player speaks; a plugin outside it stays in the list with the reason and is not started, its store and sign-in kept. → [plugins](../../docs/rules/plugins.md)
- **A test run's plugin is its own, and speaks to loopback only.** A run is driven by the `plugin:` steps of `FPUI_GLASS_SEQ` against a package made for it and a server on loopback; no test or run signs in to a real server. → [plugins](../../docs/rules/plugins.md)

## Commands

```bash
# the page's half: the sandbox, the protocol, the pages, version 1's contract
cd src-skathi/app && bunx vitest run src/lib/plugins
# the host's half: manifests, packages, the record, what may be reached (loopback servers)
cd src-skathi && FFMPEG_DIR=$PWD/ffmpeg-macos LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib \
  DYLD_FALLBACK_LIBRARY_PATH=$PWD/lib cargo test --locked plugins
# a run: a package installed and driven in process (docs/plugins.md, "Driving a run")
FPUI_GLASS_SEQ='plugin:install=/path/to/a.fpplugin@1500,plugin:open=org.example.shelf/library@2500,plugin:log@5000' \
  MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh NAME
```
