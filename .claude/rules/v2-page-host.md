---
paths:
  - "src-skathi/app/src/host/**"
  - "src-skathi/app/src/shell/**"
  - "src-skathi/app/src/dev/**"
  - "src-skathi/app/src/main.ts"
  - "src-skathi/app/src/lib/platform.ts"
  - "src-skathi/src/*_module.rs"
  - "src-skathi/src/commands.rs"
  - "src-skathi/src/net_runtime.rs"
  - "src-skathi/src/main.rs"
  - "src-skathi/scripts/check-host-boundary.mjs"
---

# Version 2: the layer to the host, the shell and the drivers

How the page asks the host for something, and what stands around the page.

## Modules

| Path (`src-skathi/app/src/`) | What lives there |
|---|---|
| `host/native.ts` | The one file that imports the host's Rust modules (`native:*`, typed in `native-modules.d.ts`) and Skathi's objects (`skathi:app`, `skathi:runtime`); `mpv-fake.ts` stands in on a stock workload |
| `host/platform.ts`, `mpv.ts`, `window.ts`, `fullscreen.ts` | Which system this is; libmpv as the page drives it; the window in the page's physical pixels, its events, the fullscreen transition |
| `host/*.ts` | One module per area for the rest (`files`, `thumbs`, `cast`, `torrents`, `catalog`, `updater`, …) |
| `host/unavailable.ts`, `calls.ts`, `connect.ts` | What the host does not do yet; the per-function counter; the host's events as subscriptions |
| `shell/` | What stands around the page: `start.ts` (events, first attributes, drivers, window, in a fixed order), `look.ts`, `Root.svelte` (the video under the page), `Overrides.svelte` (CSS Skathi draws differently), `fonts.ts`, the glass bar's helpers |
| `dev/` | The drivers behind the `FPUI_*` switches, one file per family (`seq.ts` is `FPUI_GLASS_SEQ`) |

## Rules

- **Who may import what** (`bun run check-host`): `src/lib` and `src/routes` the typed modules, never `host/{native,connect,calls}`; `src/host` nothing of the page, the shell or the drivers; only `src/shell` and `src/dev` may read `host/native`.
- **An unported feature is declared in `host/unavailable.ts`, never answered ad hoc.** Its typed function returns `notYet(feature, id, neutral)`, or refuses through `refuse`; no `null` at a call site, no `try`/`catch` for a call that "is not there yet". Porting replaces the body and takes the row out; a new missing feature gets a row first.
- **A host function is typed by what the host answers**, from `native-modules.d.ts`; an unported one is generic in its result. A failure crosses as its message (a string). Every function is counted in `host/calls.ts` as `area.name`: the `calls` step of `FPUI_GLASS_SEQ` prints the map.
- **The platform comes from `host/platform`, never the user agent** (`check-host` fails on `navigator.userAgent`, `platform`, `userAgentData`). The page imports `IS_MAC` from `$lib/platform`. A unit test runs on neither system unless it mocks `$lib/platform` or `skathi:os`.
- **Before writing host code of our own, look for Skathi's.** The table [README, "Skathi's own APIs"](../../src-skathi/README.md) says what is taken and why the rest is not; a row that stops being true is changed with the code. Skathi's objects come from `skathi:*`, in `src/host` only.
- **A call into the host holds the page's thread for as long as it runs**, and one into mpv waits for mpv's core. So: state behind a mutex is a plain function; a moment of disk is a `#[task]` (four workers, which the storyboard shares); a wait on a network or a process is a plain function that takes a number, spawns on the host's runtime and answers with the module's `done` event, `{id, ok, value | error}`, a promise in `host/` (`job` in `host/cast.ts`). Pace what is sent to a busy mpv by its answer, not by the call's return. `callTime` in `host/calls.ts` counts it. → [KNOWN-ISSUES 66](../../src-skathi/KNOWN-ISSUES.md)
- **What the layer fakes is marked** `TODO(skathi-api)` with the API that can replace it and what that API lacks. Replacing one changes behavior: one API to a commit.
- **`main.ts` imports `@skathi-native/runtime/svelte` before the shell**: it installs the document `shell/start.ts` writes to in its first lines, and the start fails without it.
- **The drivers keep their switches and their lines**: measurement scripts on both systems parse them. A driver is moved or extended, not reworded, and `shell/start.ts` runs them in their order inside one `try`.
- **A plugin is known by its isolate's name, and what it may do is asked of its record on every call.** The page makes isolates only through `host/isolator.ts`; `src/plugins_module.rs` and `plugins::Store` refuse one that is off, unapproved or did not declare the permission. Nothing names a particular plugin. A development build that writes a partition's cookies asks the keychain for `exe:<executable name>`: run a copy under a name of your own, or a prompt blocks every later secret. → [v2-plugins](v2-plugins.md)
