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

What a build is made of, its version and name, and how an update is fetched. The whole:
[`src-skathi/README.md`](../../src-skathi/README.md), [`docs/v2-beta-release.md`](../../docs/v2-beta-release.md).

## Rules

- **What is common is at the repository root, and the list is `CLAUDE.md`'s** ("Two generations"). What a build takes from there: `static/` (the payload's public directory), `LICENSE`, `shared/path-under.txt` (`include_str!` in `src/thumbs.rs`), `shared/announce/` (`src/announce.rs`), `licenses/` through `scripts/gen-notices.mjs` (which writes `src-skathi/THIRD-PARTY-NOTICES.md`, shipped by `stage.mjs`), `scripts/dmg-settings.py`. Changing one changes both players. The Rust toolchain is not common: `rust-toolchain.toml` here, the pin in `rust.yml` for version 1.
- **The FFmpeg SDK defaults are this folder's**: `ffmpeg-macos/`, and on Windows `ffmpeg/` and `tools/` (`.cargo/config.toml`, in front of version 1's root one). `FFMPEG_DIR` and `LIBCLANG_PATH` win over both; `build-windows.sh` stops when it finds no SDK rather than taking version 1's.
- **The payload and the crate come from one Skathi version**: the `skathi` line of `Cargo.toml` and `@skathi-native/{runtime,cli}` in `app/package.json`, moved together. A payload of another version is refused at start; `skathi-version.mjs` and `check-payload.mjs` check it. The desktop services' Cargo features are on the `skathi` line; its inner crates are never dependencies.
- **A build has one version, `FP_VERSION`, and the payload carries it** (Settings, About shows the payload's). Set it for `build-macos.sh`, `build-windows.sh` or `bun run payload` before packaging: `scripts/payload-version.mjs` hands `sk` a copy of `sk.config.json`, never writing the tracked one. `bundle-macos.sh` refuses another number; a Windows package is checked by hand (`payload-version.mjs check VERSION app.skpk`). Unset, it is 2.0.0.
- **The name is "Frame Player 2", and "beta" is in no name.** `app.frameplayer2`, `FramePlayer2`, the `osx-arm64-stable` / `win-x64-stable` channels and the data folder are permanent; "beta" is the version's tag, read by `isBeta`. A component says the name through `APP_NAME` (`lib/app-name.ts`). Icons are rendered by `scripts/make-icons.mjs` from `icons/*.svg`.
- **An update's packages come from two hosts, and the site only says which goes first.** For the built-in feed alone (`is_built_in` in `src/update.rs`) each package is tried at its GitHub release and at the bucket (`download_order`), both held to the signed feed's size and SHA-256 by `update_fetch`. `HINT_URL` is asked for 2.5 s, never by the site's mirror; only an exact `{"first":"bucket"}` (`parse_hint`) puts the bucket first. The hint is unsigned, so it may never decide anything but the order.
- **The first host is bounded** (`first_limits`: two attempts, six failures, a minute plus the package at 128 KiB/s), so a cut transfer or a bad file gives way to the other. When the other fails too, a first host that only ran out of its share (`fetch_or_ran_out`) resumes with `last_limits`: the order never costs an update.
- **On Windows the deltas are patched by our own call of `Update.exe`** (`src/windows/delta.rs`): Velopack starts it without `STARTF_FORCEOFFFEEDBACK`, and Windows shows the busy cursor for seconds. A failure goes to Velopack for the full package. A move of the `velopack` pin compares the file with the crate's `download_and_apply_delta_updates` and `download_updates`.
- **The type check leaves two things alone** (`app/tsconfig.json`): `@skathi-native/runtime` is mapped to its DOM surface, since it ships as TypeScript; node's types stay out (their timers return an object, the runtime's a number), so tests that use `node:fs` are run by vitest and not checked.

## Commands

```bash
# macOS, once: the library set (src-skathi/lib + src-skathi/ffmpeg-macos)
scripts/build-macos-libs-v2.sh
# packages, payload, exe — or `payload` / `exe` alone (FFMPEG_DIR overrides src-skathi/ffmpeg-macos)
src-skathi/scripts/build-macos.sh
# …for a beta: its number into the payload, then the version it carries
FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh payload
node src-skathi/scripts/payload-version.mjs read
# the notices of both generations, from the root
bun run notices:check
```

Windows: `src-skathi/scripts/build-windows.sh` from Git Bash (README, "Build and package (Windows)").

| Workflow | What it does |
|---|---|
| `checks.yml`, job `page-v2` | The page's gates |
| `rust-v2.yml` | clippy and the tests on `windows-2025` and `macos-15`, `macos-26` too after the merge, with the published library sets and no secret; skips Windows while a set is unpublished |
| `windows-libs-v2.yml`, `macos-libs-v2.yml` | Build a library set on a `v2-win-ffmpeg*`, `v2-win-libs-*`, `v2-mac-libs-*` or `v2-libs-*` branch, check it and publish it when green; on `main` only one nobody published |
| `release-v2.yml` | Started by a pushed `v<VERSION>` tag on `main` (another `v<VERSION>-…` tag rehearses Windows, publishing nothing). Builds without clippy or tests; signs Windows through argon-chat/sign-action around two `vpk pack` runs (`pack-windows.sh`, `vpk-sign.mjs`). It never builds the Windows set; a missing macOS one it builds for itself and does not publish. `V2_MACOS_RUNNER` picks the macOS runner |
