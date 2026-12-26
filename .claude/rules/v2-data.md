---
paths:
  - "src-skathi/src/{import_v1,guest,guest_ask,guest_save,relaunch,players,credentials,feedback,catalog,file_types}.rs"
  - "src-skathi/src/macos/default_app.{m,rs}"
  - "src-skathi/app/src/host/{import-v1,new-window,players,default-apps}.ts"
  - "src-skathi/app/src/lib/import-v1/**"
  - "src-skathi/app/src/lib/import-v1.svelte.ts"
  - "src-skathi/app/src/lib/{guest-save,mirror,presets,preset-choice,mark-home}.ts"
  - "src-skathi/app/src/lib/{presets,new-window,catalog,default-app}.svelte.ts"
  - "src-skathi/app/src/lib/sync/wire.svelte.ts"
  - "src-skathi/app/src/shell/import-first.ts"
  - "src-skathi/app/src/lib/components/{ImportChoices,FromChoices}.svelte"
---

# Version 2: its data, version 1's, and more than one player

The import, a second window, the machine's other players, and the services' second names.

## Rules

- **Version 1's data is read only from a copy, and reaches the page's stores only at a start.** `src/import_v1.rs` alone touches `app.frameplayer`: it copies the web view's store into `import/<time>/`, reads and deletes the copy (opening the store in place can create files beside it), refuses while version 1 has it open (`running`) and writes nothing of version 1's. The page's stores are read once and written back whole, so the values wait under `frameplayer.importPending`, screened by both sides' privacy settings (`screened`), the player restarts (`restartApp`, `src/relaunch.rs`: Skathi's `app.restart` refuses in an embedded host), and `shell/import-first.ts` merges them before the shell. `lib/import-v1/{merge,pending,forgotten}.ts` therefore import nothing that reads a store. → [v2 beta release, "Migration"](../../docs/v2-beta-release.md)
- **What the import takes is an allowlist** (`RULES` in `merge.ts`): another key is dropped and named. A setting comes only where this player has its default, a timed entry where version 1's is newer, nothing about a video while the history is off or its folder excluded on either side, and nothing forgotten here (`forgotten.ts`, a hash of the identity, never the path). A new stored key version 1 also has is a line in `RULES`, or in its comment saying why not.
- **Another window of the player is another process, and a guest.** "Open in a new window" (`src/guest.rs`) starts this executable with a copy of the data folder under the cache's `guests/`, deleted when it ends. Nothing a guest writes reaches the first player's folder by its own hand: two processes on one storage file are last-writer-wins. So:
  - a host file a second window must *read* is a line in `COPIED`;
  - what changes the system (the default player, file types, the keychain account, a subtitle file outside its folder) is refused or left alone in a guest, and whatever happens once per player (an update, the import, a registration) asks `guest::is_guest()` / `isGuestWindow` first;
  - a guest's changes to the page's storage are handed over as keys and entries (`lib/guest-save.ts`), never as the file; a key that must *not* follow it home is in `OWN`, a store about a video in `IDENTIFIED_STORES`, so the first player's history rules judge it;
  - a guest asks the first player to open a window (`src/guest_ask.rs`: `window.sock` on macOS, a named pipe on Windows whose server's user is checked before a path is sent), and every such ask has an answer for a first player that is not there;
  - its folder is removed only when the process in `guest.pid` is gone, by `remove_dir_all`, which takes a link and never what it points at (mpv's shader cache is one); on Windows it starts with `SK_SINGLE_INSTANCE=0`, so a start from Explorer goes to the first player.
- **Which other players a machine has is read for onboarding and goes nowhere else** (`src/players.rs`, `$host/players`): not logged, reported or written, and their icons come from their own installations. A preset (`lib/presets.ts`) is a middle layer without a store per setting: switching (`switchBehavior`, `setKeyPreset`) moves only what still has the old preset's value.
- **The built-in services have a second name, and only they do** (`lib/mirror.ts`; `MIRROR_URL` in `src/feedback.rs`): the relay, the metadata proxy and the report intake, for networks that cut the usual one. A call that fails by the network goes to the other, and the one that answered goes first for 30 min, in memory.
  - The relay's socket has 3 s to open and be answered (`openTimeoutMs`, longer on later attempts); any drop flips the name. The catalog retries all but the proxy's own 4xx, with a 3 s connect and 8 s read limit (`tmdb_http`). A report gives the first name 20 s of its 45 and is `unconfirmed` when both fail if either was.
  - An address the viewer set is used as it is: only the exact built-in one has a mirror (`builtIn`), and `FP_FEEDBACK_URL` is one address. Posters follow the name that goes first (`posterProxy`); an invitation names the one this player reached (`wire.via`); `releaseSeat` goes to the other name only when the first never opened.
  - Update feeds and the update's source hint never use it: a mirror's answer is by the mirror's country.
