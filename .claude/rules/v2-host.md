---
paths:
  - "src-skathi/**"
---

# Version 2 — the short form

Version 2 of the player: the page drawn by [Skathi](https://github.com/argon-chat/skathi) instead of a
web view, mpv drawing through its render API into the page instead of into a native window behind it.
Everything of it is under `src-skathi/`; the whole of it is [`src-skathi/README.md`](../../src-skathi/README.md)
(layout, build, packaging, every developer switch) and
[`src-skathi/KNOWN-ISSUES.md`](../../src-skathi/KNOWN-ISSUES.md) (each problem seen in a build, numbered,
with its cause and its fix). Claude Code loads this file when a file under `src-skathi/` is opened with
Read/Edit/Write.

**This is version 2.** The other chapters were written for version 1 (`src/`, `src-tauri/`). A chapter's
rules apply to version 2's copy of the page only where that chapter says so under "Two generations";
a chapter marked "Version 1 only" is not a rule here. Nothing under `src-skathi/` imports a file of
`src/`, and a change made in one page is not made in the other by itself: a fix both need is made twice,
on purpose.
## Modules

| Path | What lives there |
|---|---|
| `src-skathi/app/` | The page project, its own bun project (`package.json`, `bun.lock`, `tsconfig.json`): `vite.config.ts` is the Skathi build's (`sk` reads it), `vitest.config.ts` the tests', `sk.config.json` the app's name, window and platforms |
| `src-skathi/app/src/{lib,routes}/`, `app.css` | Version 2's page. It began as a copy of version 1's `src/` and has been its own since; `$lib` is `app/src/lib`. `routes/` holds the three files the page is mounted from by hand (`main.ts`), not a SvelteKit router |
| `src-skathi/src/` | The host, a Rust crate (`frameplayer-v2`): `main.rs` the root, `commands.rs`, `thumbs.rs` and `subtitle_fonts.rs` version 1's code with Tauri taken out; `color.rs`, `crop.rs`, `power.rs`, `lan_sweep.rs`, `frame_step.rs` and the files under `cast/` and `dlna/` copies of version 1's files of the same names; `net_runtime.rs` the tokio runtime casting runs on; `opensubtitles.rs` version 1's subtitle search without Tauri, behind `subtitles_module.rs` (`native:subtitles`), its account kept by `credentials.rs` (the login keychain, the Credential Manager) under `app.frameplayer2.opensubtitles`; `ytdlp.rs` (`native:ytdlp`) version 1's yt-dlp commands, the copy in the data folder's `bin/`; `import_v1.rs` (`native:importv1`) version 1's data found and read for the import; `cast/`, `dlna/`, `airplay.rs`, `airplay_hls.rs`, `cast_module.rs` casting to a television (`native:cast`: Google Cast, DLNA, and AirPlay on a Mac, whose system half is `macos/airplay.{m,rs}` with `macos/net_route.rs`; the rules are the casting chapter's); `macos/` and `windows/` the `native:mpv` module, libmpv and its render routes, the window |
| `src-skathi/{lua,shaders,icons,dmg}/` | What the build stages and packages, all of it this folder's own: mpv's scripts (`zoompan.lua`, `sublines.lua`), the upscaler shaders and the onboarding backdrop's shaders and loop, the three icon files the bundle, the Windows exe and `sk.config.json` use, the disk image's background |
| `src-skathi/{patches,scripts}/` | The mpv patches; `stage.mjs`, `build-*.sh`, `run-macos.sh`, the bundling and disk-image scripts, `check-host-boundary.mjs` and `check-separation.mjs` |

## Rules

- **What is built or fetched is ignored by git and never added.** `lib/`, `ffmpeg-macos/`, `ffmpeg/`, `tools/`, `resources/`, `target/`, `runs/`, `app/{.skathi,dist,public,node_modules}/`: add files by explicit path. Skathi's gpui is the Skathi release's own, with no local copy (the one fix that needed a copy is upstream since 0.10). → [README, "Skathi"](../../src-skathi/README.md)
- **Nothing under `src-skathi/` reads a file of `src/` or `src-tauri/`, at build, stage or package time.** No `#[path]` out of the crate, no `../src`, no `$lib` outside `app/src/lib`, no icon or resource taken from version 1's folders. `bun run check-separation` (a gate, `scripts/check-separation.mjs`) reads version 2's code, scripts and configuration and fails on a line that names them; a comment may say where a module began, and Markdown is not read. A new exception is a line in that script's `ALLOW`, with its reason.
- **A copied module is version 2's own, and its header says so.** `src/{color,crop,power,lan_sweep,frame_step}.rs` and the files under `src/cast/` and `src/dlna/` began as version 1's files; each header says what differs (for casting: no Tauri, the tasks on `net_runtime.rs`, and what its header lists). A fix needed by both generations is made in both files, each time against the code as it is there; nothing keeps them equal, and nothing should be made to. The same holds for `lua/`, the upscaler shaders in `shaders/`, `icons/` and `dmg/background.tiff`; the artwork's masters and the scripts that render them (`scripts/make-macos-icns.sh`, `scripts/make-dmg-background.sh`) are version 1's.
- **The page reaches the host only through `app/src/host/`.** `src/lib` and `src/routes` import the typed modules (`$host/mpv`, `$host/window`, `$host/files`, …) and never `native:*`, `skathi:*`, `@skathi-native/runtime`, or the layer's internals (`host/native`, `host/connect`, `host/calls`); `src/host` imports nothing of the page, the shell or the drivers; only `src/shell` and `src/dev` may read `host/native` directly. No Tauri package comes back. `bun run check-host` (a gate, `scripts/check-host-boundary.mjs`) reads the imports and fails on any of these.
- **No test or development run speaks to a device on the network.** Casting is tested against the receivers in `src/cast/fake.rs` and `src/dlna/fake.rs`, on loopback; a run of the player gets them through `FPUI_CAST_DEVICES`, which lists loopback devices and starts no discovery. The cast menu is not opened in a run without it. AirPlay's route detection and its browse for receivers' names are network presence too and are off under the same switch; its session is tested over a scripted backend (`src/airplay/tests.rs`), and the route picker is never pressed outside a viewer's own click (`airplay:probe` of the test sequence makes and places it, and takes it away).
- **A test run never touches the installed player or a viewer's data, and never makes a sound.** Its own `FPUI_DATA_DIR`, `FPUI_MUTE=1` (`run-macos.sh` sets both), driven in process through the `FPUI_*` switches rather than by synthetic input. → [README, "Developer switches"](../../src-skathi/README.md)

## Commands

```bash
# the page's gates: svelte-check, check-runes, check-imports, check-host, check-separation, css-orphans, vitest (from src-skathi/app)
cd src-skathi/app && bun run gates

# the host's checks (an isolated target dir while anything else builds)
cd src-skathi && FFMPEG_DIR=$PWD/ffmpeg-macos LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib \
  CARGO_TARGET_DIR=/some/tmp/target-v2 cargo clippy --locked --all-targets -- -D warnings
cd src-skathi && FFMPEG_DIR=$PWD/ffmpeg-macos LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib \
  DYLD_FALLBACK_LIBRARY_PATH=$PWD/lib CARGO_TARGET_DIR=/some/tmp/target-v2 cargo test --locked
```
