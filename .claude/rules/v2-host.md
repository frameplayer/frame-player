---
paths:
  - "src-skathi/**"
---

# Version 2: what holds everywhere under `src-skathi/`

The page is drawn by [Skathi](https://github.com/argon-chat/skathi) instead of a web view, and mpv draws through its
render API under it. The whole: [`README.md`](../../src-skathi/README.md) (layout, build, every developer switch) and
[`KNOWN-ISSUES.md`](../../src-skathi/KNOWN-ISSUES.md) (each problem, numbered). The chapters written for version 1
apply here only where they say so under "Two generations".

| Rules | For |
|---|---|
| [v2-page-host](v2-page-host.md) | `app/src/{host,shell,dev}`: how the page asks the host, isolates, the drivers |
| [v2-picture](v2-picture.md) | mpv and its picture on both systems, upscalers, `neural/`, `scrub/`, the graphics card |
| [v2-window](v2-window.md) | The window, resizing, the menu bar, quitting |
| [v2-data](v2-data.md) | The import from version 1, a second window, presets, the services' mirrors |
| [v2-build](v2-build.md) | Build, version, updates, workflows |
| [v2-style](v2-style.md) | Tokens, icons, faces, what Skathi draws differently |
| [v2-room](v2-room.md) | Watching together, version 2's half |
| [v2-plugins](v2-plugins.md) | Plugins |
| [ui-surfaces](ui-surfaces.md), `ui-*.md` | The surfaces: settings, start screen, menus, bars; [look](ui-look.md) and [onboarding](ui-onboarding.md) are version 2's alone |

## Modules

| Path | What lives there |
|---|---|
| `app/` | The page, its own bun project; `vite.config.ts` is the Skathi build's, `sk.config.json` the app's name, window and platforms |
| `app/src/{lib,routes}/`, `app.css` | The page's code; `$lib` is `app/src/lib`. `routes/` is mounted by hand from `main.ts`, not a SvelteKit router |
| `src/` | The host, a Rust crate (`frameplayer-v2`): `*_module.rs` are what the page calls (`native:*`), `macos/` and `windows/` libmpv, its render routes and the window, `cast/`, `dlna/`, `airplay*` casting (the casting chapter's rules), `thumbs.rs`, `opensubtitles.rs`, `ytdlp.rs` version 1's code without Tauri |
| `neural/`, `scrub/`, `share/` | Crates apart, each with a lab that measures it without the player |
| `lua/`, `shaders/`, `icons/`, `dmg/`, `patches/`, `scripts/` | What the build stages and packages, and the build itself |

## Rules

- **Nothing here reads a file of `src/` or `src-tauri/`**, at build, stage or package time: no `#[path]`, `../src`, icon or resource. `bun run check-separation` (a gate) fails on a line that names them; an exception is a line in its `ALLOW` with the reason.
- **A copied module is version 2's own, and its header says what differs** (`color`, `crop`, `power`, `lan_sweep`, `frame_step`, `cast/`, `dlna/`, `lua/`, the shaders). A fix both generations need is made twice, against each code as it is; nothing should keep them equal.
- **The page reaches the host only through `app/src/host/`**: `src/lib` and `src/routes` import `$host/*`, never `native:*`, `skathi:*` or `@skathi-native/runtime`. `bun run check-host` (a gate) holds it. → [v2-page-host](v2-page-host.md)
- **A call into the host holds the page's thread while it runs**, one into mpv until mpv's core takes it: never in a loop or on every frame without waiting for the last answer. → [v2-page-host](v2-page-host.md)
- **No page script reads a box while the window is resized by hand** (`getBoundingClientRect`, `offset*`, `client*`, `scroll*`): put it off with `deferWhileResizing`; no stylesheet uses a viewport unit. → [v2-window](v2-window.md)
- **What is built or fetched is ignored by git and never added** (`lib/`, `ffmpeg*/`, `tools/`, `resources/`, `target/`, `runs/`, `app/{.skathi,dist,public,node_modules}/`): add files by explicit path.
- **A test run never touches the installed player or a viewer's data, and makes no sound**: its own `FPUI_DATA_DIR` and `FPUI_MUTE=1` (`run-macos.sh` sets both), driven through the `FPUI_*` switches, not synthetic input.
- **No test or development run speaks to a device on the network.** Casting is tested against `src/cast/fake.rs` and `src/dlna/fake.rs` on loopback; a run of the player gets them through `FPUI_CAST_DEVICES`, which starts no discovery (AirPlay's included). Without it the cast menu is not opened. AirPlay's session is tested over a scripted backend (`src/airplay/tests.rs`); no run presses the route picker.

## Commands

```bash
# the page's gates (svelte-check, check-runes, check-imports, check-host, check-separation, css-orphans, vitest)
cd src-skathi/app && bun run gates
# a development run: background, muted, no focus, data in src-skathi/runs/NAME/data
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh NAME clip.mp4
# the host's checks on macOS (an isolated target dir while anything else builds)
cd src-skathi && export FFMPEG_DIR=$PWD/ffmpeg-macos LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib \
  DYLD_FALLBACK_LIBRARY_PATH=$PWD/lib CARGO_TARGET_DIR=/some/tmp/target-v2
cargo clippy --locked --all-targets -- -D warnings && cargo test --locked
```
