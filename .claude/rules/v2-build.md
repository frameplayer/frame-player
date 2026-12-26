---
paths:
  - "src-skathi/scripts/**"
  - "src-skathi/{Cargo.toml,Cargo.lock,build.rs,VERSION,rust-toolchain.toml,update-keys.txt,file-types.json,frameplayer2.entitlements}"
  - "src-skathi/{dmg,icons}/**"
  - "src-skathi/app/{package.json,sk.config.json,tsconfig.json,vite.config.ts,vitest.config.ts}"
  - "src-skathi/src/{update,update_fetch}.rs"
  - "src-skathi/src/windows/delta.rs"
  - "src-skathi/app/src/host/updater.ts"
  - "src-skathi/app/src/lib/{updater,portable,whats-new}.svelte.ts"
  - "src-skathi/app/src/lib/{app-name,release-notes}.ts"
  - "src-skathi/app/src/lib/components/{LicensesDialog,WhatsNewDialog}.svelte"
  - "scripts/*-v2.*"
  - ".github/workflows/*-v2.yml"
  - ".changeset-v2/**"
  - "changelog-v2/**"
---

# Version 2: build, release, updates

What a build is made of, its version and name, and how an update is fetched. The whole: `src-skathi/README.md`, `docs/v2-beta-release.md`.

## Rules

- **What is common is at the repository root, and it is the whole list.** `static/` (the payload's public directory: the four Rubik faces and `tmdb.svg`; `favicon.png` travels with it and only version 1 uses it), `LICENSE` (staged), `shared/path-under.txt` (`include_str!` in `src/thumbs.rs`, and a page test) and `shared/sync-protocol.txt` (a page test), `shared/announce/` (the feed's key and signed vectors: `src/announce.rs` and a page test), `licenses/` and `scripts/gen-notices.mjs` (which writes `src-skathi/THIRD-PARTY-NOTICES.md`, the file `stage.mjs` ships), `scripts/{check-runes,check-imports,css-orphans}.mjs`, `scripts/build-macos-libs-v2.sh` with `check-macos-licenses.sh`, `scripts/dmg-settings.py` (given version 2's icon and background as defines), `.prototools`. Changing one of these changes both players. The Rust toolchain is not common: `rust-toolchain.toml` here, the pin in `rust.yml` for version 1.
- **The FFmpeg SDK defaults are this folder's.** `ffmpeg-macos/` on macOS (`build-macos.sh`), `ffmpeg/` and `tools/` on Windows (`.cargo/config.toml`, which stands in front of the root one, version 1's); `FFMPEG_DIR` and `LIBCLANG_PATH` in the environment win over both. `build-windows.sh` stops with a message naming the two variables when it finds no SDK: it does not fall back to version 1's folders. → [README, "Build and package (Windows)"](../../src-skathi/README.md)
- **The payload and the crate come from one Skathi version.** Skathi comes from the registries: `skathi = "0.15"` on the `skathi` line of `Cargo.toml` and `@skathi-native/runtime` / `@skathi-native/cli` at the same exact version in `app/package.json`, moved together. A payload built by another version is refused at start, and the build scripts check (`skathi-version.mjs`, `check-payload.mjs`). The desktop services' Cargo features are on the `skathi` line (`badge` among them for `appWindow.setProgressBar`, the taskbar button's progress, which the page sets on Windows only); Skathi's inner crates are never named as dependencies. → [README, "Skathi"](../../src-skathi/README.md)
- **A build has one version, `FP_VERSION`, and the payload carries it.** Settings, About shows the payload's version (`app.getVersion()`), so the number a package is given (`bundle-macos.sh OUT VERSION`, `vpk pack -v`) is set for the payload's build first: `FP_VERSION=2.0.0-beta.N` in the environment of `build-macos.sh`, `build-windows.sh` or `bun run payload`. `scripts/payload-version.mjs` hands `sk` a copy of `sk.config.json` with that version (`--config`, a file under the ignored `app/.skathi`), so the tracked file is never written by a build; `bundle-macos.sh` refuses a payload that carries another number, and a Windows package is checked by hand (`payload-version.mjs check VERSION app.skpk`). Unset, the payload is `sk.config.json`'s 2.0.0. → [README, "The version of a build"](../../src-skathi/README.md)
- **The name is "Frame Player 2", and "beta" is in no name.** `app.frameplayer2`, `FramePlayer2` (the Velopack package and the executable), the `osx-arm64-stable` / `win-x64-stable` channels and the data folder are permanent; "beta" is `2.0.0-beta.N`, a tag `isBeta` reads from the version. A component says the name through `APP_NAME` (`lib/app-name.ts`). The icons are rendered by `scripts/make-icons.mjs` from `icons/*.svg`. Nothing here writes or registers anything of version 1's `app.frameplayer`, and only the import reads it (next rule) → [README](../../src-skathi/README.md)
- **An update's packages come from two hosts, and the site only says which goes first.** For the built-in feed alone (`is_built_in` in `src/update.rs`: `FEED_BASE`/`<platform>` exactly; an `FPUI_UPDATE_FEED` that is anything else downloads from its own folder and asks nothing) each package is tried at its GitHub release and at the bucket (`download_order`), both held to the signed feed's size and SHA-256 by `update_fetch`. Each check asks `HINT_URL` within 2.5 s, never by the site's mirror (it would answer by the mirror's country, and a copy that cannot reach the site is likely where the bucket is cut too); only an exact `{"first":"bucket"}` (`parse_hint`) puts the bucket first, and anything else keeps GitHub first. The hint is unsigned on purpose — a wrong one costs speed, never bytes — so it must never decide anything but the order. The first host, whichever it is, is bounded by `first_limits` (two attempts, six failures in all, a deadline of a minute plus the package at 128 KiB/s), so a cut transfer or a file that fails the check gives way to the other; when the other fails too, a first host that only ran out of its share (`fetch_or_ran_out`: deadline, attempts or failures in all — not a refusal or a mismatch) resumes with `last_limits`, so the order never costs an update the other order delivers. → [v2 beta release, "The jobs"](../../docs/v2-beta-release.md)
- **On Windows the deltas are patched by our own call of `Update.exe`, not Velopack's.** Windows shows the busy cursor for seconds after any GUI program starts, and Velopack starts its patcher without `STARTF_FORCEOFFFEEDBACK`; `src/windows/delta.rs` repeats its delta path (the lock, the checks, `patch`, the new `Update.exe`, the cleaning) with that flag, and a failure there goes to Velopack for the full package. A move of the `velopack` pin compares that file with the crate's `download_and_apply_delta_updates` and `download_updates`.
- **The type check leaves two things alone, and says why.** `app/tsconfig.json`: the runtime ships as TypeScript and is checked with the page, so its globals are included and `@skathi-native/runtime` is mapped to its DOM surface, as its own `tsconfig.svelte.json` does; node's types stay out (their timers return an object and the runtime's are numbers), which is why the tests that read files through `node:fs` are excluded from the check and still run by vitest.

## Commands

```bash
# macOS, once: the library set (src-skathi/lib + src-skathi/ffmpeg-macos)
scripts/build-macos-libs-v2.sh
# packages, payload, exe — or `payload` / `exe` alone (FFMPEG_DIR overrides src-skathi/ffmpeg-macos)
src-skathi/scripts/build-macos.sh
# …for a beta: its number into the payload, then the version it carries
FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh payload
node src-skathi/scripts/payload-version.mjs read
# a development run: background, muted, no focus, data in src-skathi/runs/NAME/data
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh NAME clip.mp4

Windows: `src-skathi/scripts/build-windows.sh` from Git Bash; the rest is in the README ("Build and
package (Windows)"). The notices cover both generations from the root: `bun run notices:check`.
`checks.yml`'s `page-v2` job runs the page's gates (Skathi's JS packages come from npm with `bun install`). The host's
Rust is `rust-v2.yml`: on a push to `main` or a pull request into it that touches the crate, `cargo clippy
--locked --all-targets -- -D warnings` and `cargo test --locked` on `windows-2025` and `macos-15` with Xcode 26 (after the merge on `macos-26`, the release's, as well), with the
library sets fetched as the release fetches them and no secret read. `release-v2.yml` builds without clippy or
tests; `windows-libs-v2.yml` builds the Windows library set (`scripts/build-windows-libs.ps1`) on a
`v2-win-ffmpeg*` / `v2-win-libs-*` branch that changes it, runs the same clippy and tests on Windows
against it (`rust-v2.yml` skips Windows while a set is unpublished), and publishes it to the libs bucket when
green (on `main` it only builds a set nobody published); the release never builds it. `macos-libs-v2.yml` does the
same for the macOS set (`scripts/build-macos-libs-v2.sh` on `macos-26`, on `main` or a `v2-mac-libs-*` / `v2-libs-*`
branch, a libmpv and ffmpeg smoke check, then the same publish), so `rust-v2.yml` and the release fetch it instead
of building it; the release still builds a set that is missing, for itself only, and never publishes it.
