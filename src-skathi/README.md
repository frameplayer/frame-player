# Version 2: the interface on Skathi

Version 2 is the player's interface drawn by [Skathi](https://github.com/argon-chat/skathi) instead of a web view,
with mpv rendering through its render API into the page instead of into a native window behind it. Why and how:
[docs/ROADMAP-v2.md](../docs/ROADMAP-v2.md) and [docs/native-frames.md](../docs/native-frames.md). Problems seen in
builds of version 2, and their causes: [KNOWN-ISSUES.md](KNOWN-ISSUES.md). The rules, by area:
[.claude/rules/v2-host.md](../.claude/rules/v2-host.md). The long text of this file, with its measurements and the
history of the Skathi pins, was last in commit `3499a36f`.

This folder is all of version 2. The page, the Rust modules, the mpv scripts, the shaders, the icons and the disk
image's background began as version 1's and are its own since: nothing is built, staged or packaged from `../src` or
`../src-tauri`, and `bun run check-separation` in `app/` (one of the gates) holds the code, the scripts and the
configuration to that. A fix both versions need is made in both.

What the build takes from outside is at the repository root and common to both: `../static` (the payload's public
directory) and `../LICENSE` (`scripts/stage.mjs`), `../shared/path-under.txt` (`src/thumbs.rs` and a page test),
`../shared/sync-protocol.txt` (a page test), `../shared/announce` (the feed's key and signed vectors:
`src/announce.rs` and a page test), `../vendor` (librqbit's crates), `../licenses` with `../scripts/gen-notices.mjs`
(writes `THIRD-PARTY-NOTICES.md` here, the file that is staged), the three page checks and the macOS library build
under `../scripts`, `../scripts/dmg-settings.py`, and `../.prototools`.

## Layout

| Path | What |
|---|---|
| `app/` | The Skathi app root, its own bun project. `vite.config.ts` (the Skathi build's) and `tsconfig.json` point `$lib` at `app/src/lib` and `$host` at `app/src/host`; `src/main.ts` runs `src/shell/start.ts` and mounts `src/routes`. `bun run gates` there is the page's checks |
| `app/src/{lib,routes}/`, `app/src/app.css` | The page: components, state modules, the three dictionaries, the tests beside the code |
| `app/src/host/` | The layer the page reaches the host through, one typed function per call: `mpv.ts` (libmpv), `window.ts` and `fullscreen.ts` (Skathi's `appWindow` in the page's physical pixels), a module per area for the rest, over `native.ts`, the one file that imports the `native:*` modules and Skathi's own objects, and `platform.ts` (`skathi:os`). `unavailable.ts` is the table of what the host does not do: a call into one of those answers a neutral value through `notYet`. `window.__fpHostCalls` counts every call by function; the `calls` step of `FPUI_GLASS_SEQ` prints it, and `ctime` how long each function held the page's thread since the last `ctime` |
| `app/src/shell/`, `app/src/dev/` | What runs before the page: `start.ts` connects the host's events, sets the look's first attributes (`look.ts`), wires the window and starts the developer drivers of `dev/`, one file per family (`seq.ts` is `FPUI_GLASS_SEQ`). `Root.svelte` holds the video surfaces under the page; `Overrides.svelte` the CSS restated where Skathi differs from a browser (KNOWN-ISSUES 10–13); `fonts.ts` the faces loaded at start |
| `src/main.rs` | The crate root: shared modules, then the platform's |
| `file-types.json`, `src/file_types.rs`, `scripts/file-types.mjs` | The file types the player opens, one list: the bundle's `Info.plist` (`file-types.mjs plist`), the macOS default-app calls (`src/macos/default_app.{rs,m}`; what was taken is recorded in `default-handlers.json` of the data folder, to be given back) and the Windows registration (`src/windows/shell.rs`: per user, `FramePlayer2.<ext>` ProgIds, written by the installer's hooks and at the start of an installed copy whose registration is missing or older, taken back on uninstall; a video extension's default only where the viewer chose none) |
| `src/{commands,thumbs,subtitle_fonts}.rs` | Version 1's commands, thumbnail service and subtitle fonts with Tauri taken out |
| `src/{color,crop,power,frame_step}.rs` | The thumbnail service's color path, the black-bar measurement, the battery check, the frame stepper's keyframe-group probe |
| `src/{cast,dlna}/`, `src/lan_sweep.rs`, `src/cast_module.rs`, `src/net_runtime.rs` | `native:cast`: Google Cast and DLNA (`.claude/rules/casting.md`). `cast/` is the device list, the CASTV2 client and session, the LAN file server, the ffmpeg prepare; `dlna/` the search, SOAP, the metadata, the subtitle beside the stream. Everything runs on `net_runtime.rs`, one tokio runtime; `cast_module.rs` says which call is answered at once and which by the `done` event. `cast/fake.rs` and `dlna/fake.rs` are the tests' receivers, on loopback |
| `src/airplay.rs`, `src/airplay_hls.rs`, `src/macos/airplay.{m,rs}`, `lan_ip` of `src/net_route.rs` | AirPlay, the Mac's, behind the same `native:cast`: the session's rules over a `Backend`; the `AVPlayer`, the invisible `AVRoutePickerView` and the route detector; the HLS rendition; the address the server binds to, past a VPN. **The picker is a subview of the window's content view**, which the page covers whole, so the page's anchor in CSS px is a point of that view with the vertical axis turned over; it is hidden except while a session presses it and the system's list is up. No entitlement, and no `Info.plist` key beyond casting's two |
| `src/torrent/`, `src/{torrent_storage,feed,upnp,net_route}.rs`, `src/torrent_module.rs` | `native:torrents`: the session and the release feeds (`.claude/rules/torrents-*.md` hold for both versions), on librqbit with the crates of `../vendor/`. **Every call is started and answered with the module's `done` event**, disk walks on the blocking pool, and a call that panics is answered as an error. The data is `torrents` in the cache folder. `torrent_module::raise_fd_limit` is the first thing `main` does after Velopack's hooks. `FP_TEST_MAGNET=1 cargo test --locked sintel_smoke -- --nocapture` streams from a real swarm |
| `src/catalog.rs`, `src/catalog_module.rs`, `src/oembed.rs` | `native:catalog` (`.claude/rules/catalog.md`): the metadata proxy, the release search over Torznab or the jacred API, a release's `.torrent` (cached where adding a torrent looks first), a web video's title from its own site. `chost:` and `clog` of `FPUI_GLASS_SEQ` drive the page's own path |
| `src/skip_times.rs` | Openings, recaps and credits marked by other viewers, behind `native:catalog`: IntroDB's and AniSkip's databases and the table of anime ids, downloaded whole at most every four hours into the cache's `skip-times/` and searched there |
| `share/`, `src/share_module.rs` | `native:share`: the room's film sent from player to player. `share/` is the crate (its README lists the files), `share_module.rs` the one share there is at a time, the received file's folder (`shares/` in the cache), the loopback address mpv opens. The page's side: `host/share.ts`, `lib/sync/share*.ts` (`docs/rules/sync.md`) |
| `neural/`, `src/neural_module.rs` | `native:neural`: AnimeJaNai (V2-45), a crate that reads the author's file, makes a CoreML package or a DirectML graph of it and answers libmpv's `fphost` filter; the module keeps the files under the data folder's `upscalers/`. `neural/src/motion` is smooth motion (V2-35): RIFE 4.22-lite, part of the executable, behind the filter `fpmotion` |
| `src/opensubtitles.rs`, `src/subtitles_module.rs`, `src/credentials.rs` | `native:subtitles` (`.claude/rules/tracks-and-subtitles.md`). The session and the remembered password are in the login keychain or the Credential Manager under `app.frameplayer2.opensubtitles` (a run with `FPUI_DATA_DIR` under a service of its own). A failure carries `kind` (`quota` for a spent day's allowance) and `reset`. The key: `opensubtitles.key` in the data folder, then `src-skathi/.opensubtitles-key` (ignored; debug builds), then `FP_OPENSUBTITLES_KEY` at build time |
| `src/ytdlp.rs` | `native:ytdlp`: where yt-dlp is (the player's own copy in the data folder's `bin/`, then `PATH` and the usual places; looked at, never run), downloading that copy (checked against the release's `SHA2-256SUMS`, run once beside the copy and only then moved over it), updating it with its own `-U`. The page gives mpv the path (`ytdl_hook-ytdl_path`); `PATH` is not changed |
| `src/plugins_module.rs`, `src/plugins/` | Plugins, somebody else's code run in Skathi isolates the page makes (`host/isolator.ts`; `.claude/rules/v2-plugins.md`). `native:plugins` is the page's, `native:pluginapi` a plugin's (a local store of 1 MiB, a synced one of 64 KiB, local until there is a sync, its secrets); the caller is known by the isolate's name, and each module refuses the other's callers. `manifest.rs` reads `plugin.json`, `package.rs` a `.fpplugin`, `gate.rs` carries a plugin's pictures and films, every hop checked by `access.rs`, `state.rs` the record, `values.rs` the stores |
| `plugin-kit/` | What a plugin's author writes with: the `fp-plugin` command, the guest half, the types, two examples. The kit is MIT (`plugin-kit/LICENSE`); `plugin-kit/harness/`, never published, is GPL-3.0-or-later with the player |
| `src/import_v1.rs` | `native:importv1`: version 1's data for the import ([docs/v2-beta-release.md](../docs/v2-beta-release.md), "Migration"). It finds a copy of version 1, says whether it is running, and reads the page's stored entries from a copy of the web view's store (WebKit's SQLite, WebView2's LevelDB), never in place. It copies the subtitle fonts, the allowed lines of `mpv.conf` and the viewer's own OpenSubtitles key; the entries are the page's to merge (`app/src/lib/import-v1/`). `src/import-fixture/` is a store Chromium wrote, for the tests. Not here: the torrents, the OpenSubtitles sign-in |
| `src/relaunch.rs` | The player started again once this process has ended (`restartApp`): Skathi's `app.restart` refuses in an embedded host, so the host starts its own executable with `FP_AFTER_EXIT=<pid>`, which waits first thing in `main`. With an update downloaded, the quit applies it and Velopack starts the player instead |
| `src/macos/` | The `native:mpv` module (`app.rs`), libmpv and its render routes (`mpv.rs`), the Vulkan producer (`vk.rs`) and its Metal un-premultiply pass (`unpremul.m`, `kernels.metal`), the `<sk-layer>` route (`child.rs`), Now Playing, AppKit glue |
| `src/{macos,windows}/preview*.rs`, `app/src/lib/components/PreviewLayer.svelte` | The preview core (V2-12): a second libmpv core for the exact frame under a resting cursor, drawing on playback's device with playback's color options. `preview.rs` is the core and its selftest, `preview_host.rs` when there is one and on what (made by the first hover, closed 6 s after the last and before playback opens a file), `preview_layer.rs` the layer under `<sk-layer name="preview">`. The page asks through `previewFrame` (`host/thumbs.ts`) and falls back on a rejection to `thumbGet`'s exact frame in Always, to the storyboard's cell in Auto. **A CSS transform does not reach a native layer**, and the popup is moved by one: `PreviewLayer.svelte` lays the layer's element out at the box the seekbar measured |
| `src/macos/{scrub.rs,scrub_look.rs,scrub.m}`, `scrub/`, `app/src/lib/scrub-engine.ts` | The pictures under a moving playhead (V2-42): `scrub/` reads and decodes the film by itself, `scrub.rs` puts its pictures into mpv's drawables and gives the layer back when mpv's exact seek has landed, `scrub_look.rs` works out what mpv draws the film with, or that the engine is not to be used. The film is closed 20 s after the last gesture |
| `src/windows/` | The same `native:mpv` module, libmpv with the D3D11 producer and the swap-chain layer routes, Win32 glue; `velo.rs` is the Velopack side |
| `patches/` | The mpv patches the default routes need ([its README](patches/README.md)) |
| `lua/`, `shaders/`, `icons/`, `dmg/` | mpv's scripts; the upscaler shaders, the onboarding backdrop's shaders and loop; `icon.png` (`app/sk.config.json`), `icon.ico` (`src/windows/app.rc`), `icon.icns` (the bundle and the disk image), rendered by `scripts/make-icons.mjs`; the disk image's background |
| `scripts/` | `stage.mjs` (the public directory and the resources), `build-*.sh`, `run-macos.sh`, the bundling and disk-image scripts, the two checks |

## Skathi

Skathi 0.16.0 from the registries: `skathi = "0.16"` on the `skathi` line of `Cargo.toml` and
`@skathi-native/runtime` and `@skathi-native/cli` at `0.16.0` in `app/package.json`. The host refuses a payload another
Skathi version built, so the numbers move together, and the build scripts hold them to each other
(`skathi-version.mjs`, `check-payload.mjs`). To move: both numbers, `cargo update -p skathi` (and, for each locked
crate the new Skathi asks newer, `cargo update <crate>@<locked version>`), `bun install` in `app/`, `bunx sk check`
there for new findings, and `node scripts/gen-notices.mjs --refresh-v2` at the repository root; commit `Cargo.lock`,
`bun.lock`, the two `licenses/v2-*.json` snapshots and `THIRD-PARTY-NOTICES.md`. `[patch.crates-io]` carries nothing of
Skathi's, and its gpui is unchanged: a fix gpui needed before upstream had it would replace every gpui crate together
by a local copy, never one alone, because Skathi reaches them by path inside its own checkout.

What this page and host have to know of it:

- **The desktop services are Cargo features, off without the crate's defaults**: the `skathi` line names the ones the
  host is built with (`badge` for `appWindow.setProgressBar` alone). `frameplayer --sk-host-info` prints what a build
  has; the page can read `runtime.features`.
- **The payload is ES modules in a SkBank archive** (`app.skpk` begins `HIVE.BANK`): static imports are evaluated in
  their order, and `main.ts` imports the runtime before the shell.
- **`main` begins with `skathi::isolator::run_helper_if_requested()`**, for the plugins' isolates. A message to an
  isolate that cannot reserve space is refused as `busy`, and the page logs it (`lib/plugins/session.ts`).
- **Windows always draws with Direct3D 12.** With no GPU that makes such a device Skathi tries the software adapter
  (WARP), and says so in a native dialog when nothing can.
- **The exe is baseline x86-64.** Skathi's own prebuilt hosts need AVX2, BMI2 and FMA; that flag is in its repository's
  `.cargo/config.toml` and never reaches a dependency, and ours asks for `+crt-static` alone. Not checked on a CPU
  without AVX2: a report of "illegal instruction" would start with the prebuilt JavaScript engine's archive.
- **Shaders are compiled in the build**: the page's (`app/shaders/`) by `sk build`, the host's (`src/macos/kernels.metal`,
  `src/windows/*.hlsl`) by `build.rs`. A Mac without the Metal toolchain fails the build. mpv's shaders stay with their
  drivers.
- **`sk` needs Bun 1.5** (`.prototools`). `sk check` reports `SK1001` on `lib/console-log.ts` (replacing `console.*`):
  a finding for an AOT image, which this player does not build.
- **`<sk-surface>` takes the focus when it is pressed**, so the two under the page (`shell/Root.svelte`) carry
  `nofocus`: a press on the picture must leave the keyboard where it was.
- **`position: fixed` is the window's** unless an ancestor has a `transform`, a `filter` or the like, as in a browser.
  The rule of putting such a box at the document's root (css.md) stays.
- **A form control's default look is taken off by `Overrides.svelte`** (KNOWN-ISSUES 52); `:focus`, `:active` and the
  other states run the element's `transition` (104).
- **A wheel gesture stays on the box it started over**, and what the inner box has no room for goes to the outer one
  mid-gesture; where the page does not want that it stops the event (`ReportDialog.svelte`). A mouse wheel's notch
  glides for 120 ms (`app.smoothWheel`, `host/app.ts`); where the page moves a box by the wheel itself it glides it the
  same way (`lib/step-glide.ts`, KNOWN-ISSUES 121). A trackpad's swipe on macOS is shared out per frame; `hptr:coast` of
  `FPUI_GLASS_SEQ` feeds one.
- **Windows 11 can round a window's corners to any radius** (`appWindow.corner`): not taken yet; the title islands'
  corners wait for it (ui-look.md, "The corners are concentric").
- **`app/sk.config.json` sets `"textRendering": "optimized"`** (DirectWrite): the closest to WebView2's text, against
  Skathi's own "skathi-mode", Windows' default and heavier. On Windows `Overrides.svelte` adds
  `font-dilation: luminance`, which brings light text on dark to Edge's weight. `SK_TEXT_RENDERING=skathi-mode` tries
  the other mode without a rebuild.

## Skathi's own APIs

What the host layer takes from Skathi, and what it does by hand or in our Rust although Skathi has something near it.
Before a new host function is written, in `app/src/host/` or in Rust, this table and Skathi's reference for the version
in use are read first; a row that stops being true is changed with the code. Adopting one is a change of behavior and
is made on its own. "From source" means read and not measured.

Taken from Skathi (imported in `app/src/host/` only, from `skathi:*`):

| For | Skathi's | In |
|---|---|---|
| Which system this is | `os.platform` of `skathi:os` | `host/platform.ts`; the page's `lib/platform.ts` re-exports it |
| Whether the connection costs money, and when the network comes back | `network.metered`, `roaming`, `overDataLimit`, the `online` / `change` events of `skathi:network` | `host/network.ts` |
| The version in the settings and the issue report; "Interface: Skathi …" | `app.getVersion()` ("The version of a build" below); `runtime.version` of `skathi:runtime` | `host/app.ts` `getVersion`, `webviewVersion` |
| A link in the browser; a file shown in its folder | `appShell.openExternal`, `appShell.showItemInFolder` | `host/app.ts` `openUrl`, `revealItemInDir` |
| The window: size, position, limits, the picture's shape held, maximize, minimize, focus, on top, on every Space, the traffic lights, drag, resize drag, the scale factor, fullscreen's plain switch | `appWindow` of `skathi:app` | `host/window.ts`, `host/fullscreen.ts`, `shell/start.ts` |
| Progress on the taskbar button | `appWindow.setProgressBar` (`badge`) | `host/window.ts`, from `bridge.svelte.ts` about once a second. Windows only: on a Mac Skathi would redraw the Dock icon with a bar across it. Not yet seen on a taskbar |
| The path of a dropped file | `appFiles.getPathForFile` | `host/window.ts` |
| The settings in a window of their own | `SkWindow` of `@skathi-native/runtime/svelte` | `host/settings-window.ts`, `SettingsHost.svelte`. By hand around it, each with a `TODO(skathi-api)`: the window's position (it reports its size only), bringing it to the front (no `focus()`), putting it in front again after the mini player's swap (KNOWN-ISSUES 103), the opening position, read as the frame's corner on macOS and as the content's when changed live (62) |
| The context menu in windows of its own | `createMenuLevel` of the runtime | `host/popup-menu.ts`, `PopupContextMenu.svelte`, on by default on both systems (`fp.popupMenu` "0" or "1" is the viewer's switch). The engine places a level, opens a submenu on hover and holds it on the way there (`aim: motion`), walks the rows and closes on Escape, a press outside and deactivation; the page adds what it lacks: the material's change while a slider is dragged, a side arrow on a slider's row, the page's font on each level's root (KNOWN-ISSUES 61). `ContextMenu.svelte` inside the window is the fallback |
| The save panel | `showSaveFilePicker` (`dialogs`) | `saveText` in `host/dialogs.ts`, the issue report: the panel and the writing in one call, from the button's click |
| The display kept on while a film plays | `navigator.wakeLock` (`power`) | `host/awake.ts`, decided in `lib/keep-awake.svelte.ts` |
| The machine kept awake while a television plays | `keepAwake` of `skathi:power` | The same two files |
| Now Playing and the media keys, Windows | `navigator.mediaSession` (`media-session`) | `host/media-listing.ts`. macOS stays on `now_playing.rs`: the engine lists everything as music, writes the whole listing again, cover and all, at every change, and ties it to the window whose event is being answered |
| The graphics card (Windows, the viewer's choice) | `gpu_adapters`, `active_gpu_adapter`, `Builder::prepare_data_dir`, `SK_ADAPTER` | `src/windows/gpu_choice.rs`, `host/graphics.ts`. Ours keeps the choice and the mark of a start that never drew: Skathi keeps none, a LUID ends with Windows' session, and `Builder::gpu_preference` is fixed before the single instance is settled |
| Links and files from the system | Windows: `"singleInstance"`, `Builder::desktop_launch(true)`, `appLaunch` (its `url`, `argv` and `launch` event), `registerProtocol`. macOS: `Builder::on_open_urls` | `host/app.ts`, `host/connect.ts`, `windows/app.rs`, `macos/app.rs`; the rules are under the table |
| Haptics on a Mac's trackpad | `appHaptics` | `host/haptics.ts` `alignmentTick` |
| Text on the clipboard, the system's language, storage | `navigator.clipboard`, `navigator.language`, `localStorage` | the page; a text field's menu is `FieldMenu.svelte` (the engine has none, nor a way to ask its editor for a paste) |

`SK_SHELL=record` makes `appShell` check a call and answer without opening anything, with a `[shell]` line on stderr
(from source): a test run that clicks a link sets it.

**Links.** `frameplayer2://` (a room's invitation; version 1 keeps `frameplayer://`) only ever raises the room dialog
with its code, and a link on the command line is never a file to play (`commands::is_player_link`). On Windows an
installed copy registers the scheme at each start (`registerLinkScheme`); not `"protocols"` in `sk.config.json`, which
would register it for a portable copy too and leave the registry naming a folder that can be carried away; the uninstall
hook takes the scheme out when its command starts the copy being removed. On macOS it is in the bundle's `Info.plist`,
and since `on_open_urls` stands in place of Skathi's own handling the host sorts links from files itself. `magnet:` on
Windows: the player is one candidate and never its owner (the ProgId `FramePlayer2.Magnet` in `URLAssociations`;
`Classes\magnet` stays a torrent client's), read from `argv` (`takeLaunchMagnet`); macOS declares no `magnet:` scheme.
Not run on Windows yet. `SK_SINGLE_INSTANCE=0` lets two copies run side by side. macOS keeps no lock of its own:
LaunchServices sends a bundle's files to the copy that runs.

Not taken, and why ("planned" is decided, and waits for nothing else):

| What version 2 does itself | Skathi's nearest | Why it stays |
|---|---|---|
| The bin: `trashFile` in Rust | `appShell.trashItem` | Ours first makes the storyboard decoder let go of the file (without that the Recycle Bin refuses, and a cache is written for a file that is gone) and refuses anything but a regular file. Planned, with a release of the decoder's handle before it; on Windows it changes the mechanism and has to be checked there |
| The files of the command line: `takePendingFiles` in Rust | `appLaunch.paths` | Empty in an embedder unless the builder hands the arguments over (measured), and it leaves URLs out, which ours keeps. `-f` / `--fullscreen` / `--fs` are read beside them (`takeFullscreenRequest`) |
| The data folder: `dataDir()` from Rust | `appStorage.folder` | The same path, but the folder is the Rust's to decide: `SK_DATA_DIR` moves Skathi's alone, and a test run's isolation rests on `FPUI_DATA_DIR` |
| Paths joined in JS (`host/paths.ts`) | `Path` of `skathi:fs` | Usable without the `fs` feature (from source). Planned |
| `folderEntries`, `pathsExist`, mpv.conf, the notices: Rust | `fs` and `dirs` of `skathi:fs` | Behind the Cargo feature `fs`, which this build does not turn on (every call rejects with `ENOTSUP`). The app's own folders need no permission; a film's does, by `Builder::allow_fs_read`, and a film can be on any volume. Planned: mpv.conf and the notices first |
| The open panel in Rust: no title, no filters, no starting folder | `showOpenFilePicker`, `showDirectoryPicker` | It has the filters, a `startIn` path and a `title` (from source) and wants a user's gesture, which a native module can grant with `js::grant_user_activation(cx)`. Ours stays until the page's call is measured from each place that opens one |
| The display as `main` at 0,0 (`currentMonitor`) | `window.getScreenDetails()` | Used for the settings' window only. A macOS window's position is global (0,0 the primary display's top-left corner); a Mac with two displays has not been run |
| A frame on the clipboard, in Rust | `navigator.clipboard.write` with `image/png` | Ours renders the frame and writes it in one Rust call; the page's would need the PNG's bytes in JS first |
| The system's double-click time (`doubleClickTime`), whether the primary button is down | `os.doubleClickInterval`; `moveend` and `resizeend` of `appWindow` | The interval can go over, on its own (from source). The buttons are not exposed; the two events fire when the system's own move or resize loop ends, which is what the state is asked for. On Windows Skathi hears that through a subclass of its own beside ours in `windows/rz.rs`: to be seen there before either is relied on |
| Another window of the player (`src/guest.rs`, `host/new-window.ts`) | none: `SkWindow` is a part of the one page, and Skathi runs one runtime and one document in a process | Ours: a second process, a guest; see below |
| Key hints as text (`keys.svelte.ts` `hint()`) | `SkKbd`, `SkKeyMap` | Not tried. The table of actions stays the page's (the editor stores codes); `SkKbd` is a candidate for how a hint is drawn |
| No notifications | `appNotifications` | Nothing in the player notifies. A candidate for "the download finished" of a torrent |
| The process above other programs while something plays (Windows) | none | `SetPriorityClass` in `src/windows/priority.rs`, `host/priority.ts` |
| The system's accent color (`src/{macos,windows}/accent.rs`) | the CSS keyword `AccentColor` | System colors are not supported, and no API says the color |
| The default sound output (`src/audio_output.rs`) | none | CoreAudio's default output and WASAPI's multimedia endpoint, polled every 1.5 s on a thread of its own |
| Fingers on the trackpad through a scroll (`src/macos/scroll_phase.rs`) | the `wheel` event | It carries no phase, so a pause cannot be told from the end; a local monitor reads `NSEvent.phase` and returns every event as it came |
| The macOS menu bar (`src/macos/app_menu.{m,rs}`) | the bar Skathi builds, in English | No call adds an item or retitles one: the host does both in AppKit's own menu |
| On battery? (`power.rs`) | `navigator.getBattery` | Asked by the Rust storyboard pass, not by the page |
| The language of Skathi's own dialogs | `appLocale.language` | Planned: to follow the interface's language. Not set today |
| libmpv, the FFmpeg decoder; yt-dlp | `skathi:ffi`, `skathi:process` | The render API needs our threads and GPU objects. Finding yt-dlp reads the environment and the data folder, the download streams to a file the page never holds, and the `process` feature is left out of this build |

Not used at all: the tray and notifications (their Cargo features are on), global hotkeys and gamepads (off), permissions, capture,
`TcpSocket` (`sockets`, off), `skathi:serial`, `skathi:hid`, `skathi:usb`, `skathi:diagnostics`, `Builder::std_module`.
Touch is Windows' and Wayland's; no touch screen has been tried.

**A window of another process: the guest.** Its rules are in `.claude/rules/v2-data.md`, "Another window of the player
is another process, and a guest". What is where:

- `src/guest.rs` starts this executable with `FP_GUEST_DIR` (its folder under the cache's `guests/`, which
  `commands::data_dir` and `cache_dir` answer with), `FP_GUEST_ROOT`, `FP_GUEST_ORIGIN` and `FP_GUEST_FILES` (a JSON
  array: on a command line a link would be followed to its target). The folder is a copy of the page's storage, mpv's
  settings, the host's small files, the subtitle fonts and yt-dlp, and a link to mpv's compiled shaders, the one thing
  shared. It is deleted when the guest ends, or by a later start once the process in its `guest.pid` is gone and the
  name is over a minute old. A guest whose settings could not be copied is not started.
- `app/src/lib/guest-save.ts` and `src/guest_save.rs` bring home what a guest changed in the page's storage: a batch
  `{stores, changes}` a second after a write (`saveGuestChanges`) and as the window closes (`saveGuestChangesNow`, half
  a second's wait). The first player's page judges it by its own history rules (`keepGuestChanges`, `keepsGuestEntry`)
  and shows a changed setting at its next start. With nobody listening the host writes `localStorage.json` itself, only
  under the lock on `storage.owner` that a player which is no guest holds for its life (`own_for_life`).
- `src/guest_ask.rs`: a window opened from a guest is opened by the first player, asked over `window.sock` (macOS, under
  `window.lock`) or the pipe `frameplayer2-window-<key>` (Windows, that user's alone), one JSON line each way. The page
  has twenty seconds to take a request (`answerWindowRequests`); one it has taken is answered whenever the window is
  started. Only when nobody answers does the guest make the copy itself (`[guest] no socket` / `[guest] no pipe` at a
  first player's start says it could not listen).
- What ends with a guest: its changes to mpv's settings, fonts and yt-dlp, its downloads and torrents (`torrent_set_dir`
  refuses, and the first player may not choose a folder under `guests/`: `guest::holds`), an OpenSubtitles sign-in. Its
  privacy settings are those of the moment it was opened: a folder excluded afterwards is not excluded there. It does not
  update, register anything or look at version 1's data.
- Windows: started with `SK_SINGLE_INSTANCE=0`, with no console and out of the opener's job when that is allowed, so it
  outlives the window that opened it; the shader cache is a junction (a network path gets none, and the guest compiles
  its own); an ended guest's folder is removed with retries for about six seconds.
- `fp.newWindow` (Settings, General, "Each file in a new window", off by default) sends what the system hands over to a
  new window while something plays. A new window stands 32 px down and to the right per window open (`guestIndex`) and
  never shows onboarding. `newwin`, `newwin:<path>`, `neweach:on|off` and `arrive:<path>` of `FPUI_GLASS_SEQ` drive it;
  the first window opened gets `FPUI_GUEST_SEQ` as its sequence, never the opener's own.

## Build and run (macOS)

Needs Rust from `rust-toolchain.toml`, bun and Node from the repository's `.prototools`, and the library set:

```sh
scripts/build-macos-libs-v2.sh                # once: src-skathi/lib + src-skathi/ffmpeg-macos
src-skathi/scripts/build-macos.sh               # packages, payload, exe
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh NAME clip.mp4
```

`build-macos-libs-v2.sh` builds mpv (with `patches/`), libplacebo, the Vulkan loader, FFmpeg, libass and the rest from
pinned, checksummed sources, and takes MoltenVK from KhronosGroup's release. Nothing is linked from Homebrew, every
library is `@rpath/<name>` with `@loader_path` as its only run path, and the license gate and a minimum-macOS check run
at the end. Build tools (meson, ninja, cmake, pkg-config) are the machine's. `vk.rs` loads the app's own Vulkan loader
and MoltenVK (`src-skathi/lib/`, or `Contents/Frameworks` and `Contents/Resources/vulkan/icd.d` in a bundle), never
Homebrew's; `MP_VK_LIB` and `VK_DRIVER_FILES` override. `FFMPEG_DIR` names another FFmpeg SDK than
`src-skathi/ffmpeg-macos` for `build-macos.sh`.

CI takes the set by the hash of what decides it (`scripts/libs-v2.mjs`), and the release builds it only when nobody
published one (docs/v2-beta-release.md, "The libraries").

`run-macos.sh` starts the app in the background, muted, without taking focus, with its data in
`src-skathi/runs/NAME/data`. Anything that starts the app for a test sets `FPUI_MUTE=1` the same way. The default route
needs the libmpv of `patches/`; `FPUI_ROUTE=gl` runs on a stock libmpv (`MPV_LIB_DIR`).

Devtools: `cargo build --release --no-default-features --features devtools`, and a payload built with
`publishDevtools: true` in `app/sk.config.json`. F12 then starts the same executable with `--devtools`, which is
Skathi's inspector (`main.rs`, `inspector_exe` in `src/{macos,windows}/app.rs`).

## Where version 2 keeps things

| | |
|---|---|
| Data (Skathi's storage, `config/mpv.conf`, `subtitle-fonts/`, `screenshots/`, `plugins/`, `plugin-data/`) | `~/Library/Application Support/app.frameplayer2`, `%APPDATA%\app.frameplayer2`; a Windows portable copy (`.portable` and `Update.exe` at its root) keeps it, caches included, in `FramePlayer2-data` at that root (`commands::portable_root`); `FPUI_DATA_DIR` overrides both |
| Caches (torrents, thumbnails, posters, cast copies, mpv's log; `commands::cache_dir`) | `~/Library/Caches/app.frameplayer2`, which no backup takes; `%LOCALAPPDATA%\app.frameplayer2\cache`, out of the roaming profile |
| Logs | `velopack.log` and `frameplayer.log` in the data folder of an installed copy: the second is stderr, when nothing redirected it (on macOS, when it is `/dev/null`, as for a start from Finder); the previous start's is `frameplayer.prev.log`. Libraries' lines go there at warn and above, debug while the verbose log is on (`logs::install_logger`). mpv's is `logs/mpv.log` in the cache folder (`mpv.prev.log` the previous one), made on the first open, so a session that opens nothing leaves the previous one's in place; a `log-file` in `mpv.conf` wins, and the file read is the one mpv was started with |
| Logs in the issue report | The tail of `frameplayer.log` (256 KiB, 1 MiB while the verbose log is on); a run whose stderr is a terminal or a pipe has none, and the report says so |
| The context menu in the verbose log | Every opening and closing with its reason: the page's lines are `[menu] page …` (`lib/menu-log.ts`; a row is named `<level>#<place>:<glyph>`, never by its label), and on macOS the host's `[menu] DEBUG host …` (`src/macos/menu_watch.{m,rs}`: activation, key and main windows, every mouse press with its window). With the verbose log off nothing is written and no monitor is installed |
| Resources (`lua/`, `shaders/`, the notices) | `Contents/Resources` of a bundle, `resources/` beside the exe (Windows), else `src-skathi/resources` (`scripts/stage.mjs`); `FPUI_RESOURCES` overrides |
| Payload | `Contents/Resources/app.skpk` of a bundle, `app.skpk` beside the exe (Windows), else `app/dist/release/.sk/app.skpk`; `FPUI_PAYLOAD` overrides |
| libmpv | macOS: `MPV_LIB_DIR`, else `Contents/Frameworks`, else beside the exe. Windows: `MPV_DLL`, else `libmpv-2.dll` beside the exe |

Nothing here writes version 1's data (`app.frameplayer`), and one module reads it: `src/import_v1.rs`, from a copy it
makes and deletes. Nothing read is brought into this player unless the viewer confirms the import.

## Developer switches

Switches of measurements and test runs, kept because scripts on both systems are written against them. "As before" is
the behavior a fix replaced, kept to measure against. This is not every one the code reads: a few of the drivers' own
are described where they are read (`git grep FPUI_`). The steps of `FPUI_GLASS_SEQ` are in `app/src/dev/seq.ts`.

**Runs and data**

| Variable | Platform | |
|---|---|---|
| `FPUI_MUTE=1` | both | silence for test runs: `ao=null`, `mute=yes` (Windows also `volume=0` and refuses the interface's volume commands). Unset, sound is on |
| `FPUI_HIDDEN=1` | both | the window is never shown |
| `FPUI_DATA_DIR`, `FPUI_RESOURCES`, `FPUI_PAYLOAD` | both | the data folder, the resources and the payload of a run ("Where version 2 keeps things") |
| `FPUI_NO_THUMBS=1` | both | no storyboard |
| `FPUI_IMPORT_V1=1`, `=0` | both | a run with `FPUI_DATA_DIR` does not look for the viewer's Frame Player 1; `=1` asks for it in such a run, `=0` turns it off in any. A folder chosen by hand is read either way |
| `FPUI_CAST_DEVICES=<file>` | both | the cast menu's lists come from this JSON file (`{"cast": [...], "dlna": [...]}`) and **no discovery runs**; a device not on loopback is dropped. `FP_FAKE_TV=<folder> cargo test --locked fake_televisions` starts receivers of both kinds, writes `<folder>/devices.json`, logs what they are asked and stops when `<folder>/stop` appears |
| `FPUI_FFMPEG=<file>` | both | the ffmpeg tool casting prepares a file with (`src/cast/prepare.rs` `ffmpeg_bin`) |
| `FPUI_SHARE_LOOPBACK=1` | both | a film sent to the room may go over this machine's loopback, so two players on one machine can try it (`room:press=<button>`, `room:share`) |
| `FPUI_UPDATE_FEED`, `FPUI_UPDATE_KEY`, `FPUI_UPDATE_DELAY`, `FPUI_UPDATE_APPLY=0` | both | an installed copy reads this Velopack feed (URL or folder) instead of its own; a URL's must be signed by a key of `update-keys.txt` or by `FPUI_UPDATE_KEY` (hex), a folder's is not checked. With a delay, one headless check that many seconds after the start also downloads and applies it on exit with a restart (`FPUI_UPDATE_APPLY=0`: download only) |
| `FPUI_PLUGIN_INDEX_URL`, `FPUI_PLUGIN_INDEX_KEY` | both | the plugin catalog's index from this address (its signature beside it, `.sig`), accepted with these public keys: a test catalog signed with `scripts/plugin-index.mjs` (`src/plugins/index.rs`) |
| `FP_ACTIVITY_URL`, `FP_CRASH_URL` | both, debug builds | where the daily activity report and a panic's report go, for a local `wrangler dev` of `site/activity/` (`/crash`), which wants the `x-client-ip` header the site's worker adds; the crash report also needs a release's `FP_VERSION` in the build. Without them a development build sends none |
| `FP_CRASH_TEST=<word>` | both, a copy that reports | a thread panics as the player starts, with the word in its message, which must not arrive: start once with it and once without, and the report is in Sentry with the stack's names |
| `FP_FEEDBACK_URL` | both, debug builds | where "Send" in the issue report posts; for a local `wrangler dev -c site/feedback/wrangler.jsonc`, `http://localhost:8787/submit` |
| `SK_ADAPTER=<n or part of a name>` | Windows | Skathi's own: the graphics card for a run (`warp` the software renderer), over the viewer's choice. Two `[gpu]` lines on stderr always name the card of the interface and mpv's, with their LUIDs |
| `FPUI_QUIT_HALT`, `FPUI_QUIT_TEST`, `FPUI_QUIT_LOG`, `FPUI_QUIT_ASK` | macOS | quit timing: `0` as before; a way out in process (`key`, `menu`, `close`, `dock` @ seconds); the steps on the uptime clock (KNOWN-ISSUES 26, 119) |

**The picture and mpv**

| Variable | Platform | |
|---|---|---|
| `FPUI_ROUTE` | both | macOS: `child` (default: mpv's own layer under the page, placed by `<sk-layer name="video">`), `split`, `element`, `video`, `gl` (a stock libmpv). Windows: `sklayer` (default: the swap chain in Skathi's composition under `<sk-layer>`), `split`, `video`, `element`, `layer`. All but the defaults are references for measurements |
| `FPUI_MPV_EXTRA`, `FPUI_MPV_LOG=1` | both | `"k=v;k=v"` appended to mpv's options; print them |
| `FPUI_GLASS_MPV_UNLOAD=<s>`, `context:<s>`, `off` | macOS | when the start screen ends mpv (unset, 60 s), or its render context alone (`lib/mpv-idle.svelte.ts`); `[fpui mpv]` lines say when and how long, and with `FPUI_MPV_LOG=1` which options were carried over |
| `FPUI_RING` | both | picture ring size |
| `FPUI_SDR8=0` | macOS | every file linear into half float or 8-bit, instead of file-driven surfaces |
| `FPUI_HDR=linear`, `FPUI_HDR_FMT=16` | macOS | HDR as linear EDR, mpv tone-mapping; the PQ layer in half float (both measured and rejected, KNOWN-ISSUES 25) |
| `FPUI_LEAN` | macOS | the memory levers `FPUI_OVL_RING`, `FPUI_OVL_DROP`, `FPUI_NOJIT`, `FPUI_RING`; on by default with the `lean` feature |
| `FPUI_CHILD_DRAWABLES`, `FPUI_CHILD_EVICT`, `FPUI_PIN`, `FPUI_BACKDROP` | macOS | the `child` route's layer: its pool of drawables (2), the frames after which an unused one is retired (48, 0 never), the window's backdrop pinned by the host (`0`: not), which backdrop |
| `FPUI_OVL_BAND=auto` | macOS | the overlay as a bottom band following what mpv drew (off: a line appearing above the band is missing for ~2 frames) |
| `FPUI_FRAME_SOURCE` | macOS | the window's Metal frame source: `next` (default), `auto` (Skathi's own default), `link` |
| `FPUI_RESIZE_REDRAW=0` | macOS | do not redraw a paused picture at a new element size |
| `FPUI_STATS=1`, `FPUI_MTL_LOG` | macOS | render counters, and Metal's allocated memory every 2 s (or that many ms), on stderr |
| `FPUI_PROP_LOG=1`, `FPUI_MAIN_SAMPLE=<period ms>:<from ms>:<for ms>` | macOS | where the main thread waits (KNOWN-ISSUES 41): every property read of the page's with how long mpv's core kept it, and mpv's property-change events; the main thread's stack sampled, as `[sample]` lines (`FPUI_MAIN_SAMPLE_THREAD=core` or `vo`: that thread of mpv's) |
| `FPUI_SYNC`, `FPUI_RENDERER`, `FPUI_IDLE_RING`, `FPUI_OVL_DROP`, `FPUI_EXACT_FEEDBACK`, `FPUI_LAYER_SDR`, `FPUI_LAYER_PEAK` | Windows | pacing, renderer, ring and layer details |
| `FPUI_SDR_TRC` | Windows, `sklayer` | the 8-bit layer's `target-trc`; unset, the interface's value or mpv's `auto`; `srgb` as before (KNOWN-ISSUES 28) |
| `FPUI_MMCSS=0` | Windows | the render thread out of the multimedia scheduler and mpv's VO thread at an ordinary priority, as before (KNOWN-ISSUES 118) |
| `FPUI_PACE_DIV=<n>`, `FPUI_LATE_MS=<ms>`, `FPUI_SWAP_AT=present`, `FPUI_PACE_LOG=1` | Windows, layer routes | the turns of `video-sync=display-resample` (`src/windows/vsync_pace.rs`, V2-22): a turn every `n` refreshes (1–8; 4 is a 60 Hz cadence on a 240 Hz panel); how late a turn may still start (3; 0 never, as before); the swap reported after the present, as before; a `[frameplayer pace]` line every 5 s. `stats()` carries the counters under `pace` |
| `FPUI_PREVIEW_LOG=1`, `FPUI_PREVIEW_DUMP=<dir>`, `FPUI_PREVIEW_EXTRA` | both | the preview core (V2-12): each answered hover with its time and decoder; every answered frame of a file (never a link's) as a PNG in that folder, which must exist; `"k=v;k=v"` for its options. `frameplayer --preview-selftest OUT [switches] FILE…` measures it without a window (switches over `selftest` in each `preview.rs`) |
| `FPUI_PREVIEW_VERDICTS=<path>`, `FPUI_PREVIEW_AUTO_SLOW=<ms>`, `FPUI_PREVIEW_AUTO_DROPS=<n>` | both | the file of the decoder verdicts; a run made to look slow or dropping |
| `FPUI_SCRUB_LOG=1` | macOS | the scrub engine (V2-42): each film opened, why one is left to mpv, when mpv has landed. `frameplayer --scrub-selftest OUT_DIR [NAME=VALUE…] FILE…` holds its colors against mpv's own frames |
| `FPUI_POSTER_LOG=1` | both | a line for every poster decoded (`thumbs.rs` `poster_decode`): the outcome, the time, whether its read budget stopped it; unset, only the empty ones. `FP_TEST_POSTERS=<file>|… cargo test --release poster_smoke -- --nocapture` times the decode |

**The glass bar, the menus, the settings, onboarding**

| Variable | Platform | |
|---|---|---|
| `FPUI_GLASS_SYNC` | macOS | the video held for the page frame whose glass shows it: `at` always (default with the `next` frame source), `paused` only while paused, `1` released at the page's submit, `0` never |
| `FPUI_GLASS_RETURN=0` | macOS | the picture under the glass is not handed over anew when the window comes back into sight, as before (33–61 ms of an old one, KNOWN-ISSUES 63). `FPUI_GLASS_LOG=1` prints `[fpui window]` lines |
| `FPUI_GLASS_KEEP` | Windows | while the bar is away, a frame is handed to the glass every this many ms (250), so a show starts over a picture of now; `0` none (KNOWN-ISSUES 39) |
| `FPUI_GLASS_ISOLATE` | both | the darkening of a lone bright blob behind a control: `0` none, `1` by single taps, `2` (default) by the blurred picture. No effect on the default bar, whose `limit` replaces it: it needs an effect string with `limit` 0 in `FPUI_GLASS_SHADING=<effect string>`, where `@content` and `@isolate` stand for the picture's rectangle and this argument (KNOWN-ISSUES 42) |
| `FPUI_GLASS_QUALITY` | both | the glass's tier for a run: `full`, `reduced`, `minimal`; unset `auto`, Skathi's choice from power and CPU pressure |
| `FPUI_GLASS_SEEK_RANGES` | both | what a torrent has on disk, on the seekbar (`shell/seek-ranges.ts`): `fill` (default), `line`, `edge`, `fill-always` |
| `FPUI_GLASS_CHAPTER_GAP` | both | the gap at a chapter boundary, in CSS px up to 12 (`shell/chapter-gap.ts`) |
| `FPUI_GLASS_MENU`, `FPUI_GLASS_MENU_SEQ` | both | the context menu `popup` in windows of its own or `window` inside the player's, whatever is stored; its driver, `<step>@<ms>,…` (`dev/menu-drive.ts` lists the steps), lines `[menu]` |
| `FPUI_GLASS_SETTINGS=sheet\|window` | both | where the settings open for a run (unset: `lib/settings-place.ts`). A viewer's own is the stored key `fp.settingsPlace`, with no control |
| `FPUI_GLASS_SETTINGS_SEQ=<step>@<ms>,…` | both | the settings' driver (`dev/settings-drive.ts` lists the steps), lines `[setwin]`: `open[:<section>]`, `close`, `state`, `key:`, `click:`, `type:`, `bench:<times>:<period ms>`, `forget`, and `audit[:<w>x<h>;…]`, what is cut in every section and language at each player size |
| `FPUI_GLASS_HAT_DATE=YYYY-MM-DD` | both | the date the holiday hat goes by (`lib/holiday-hat.ts`, in season from 20 December to 7 January) |
| `FPUI_ONBOARDING=always` | both | onboarding at every start without a file. An installed copy on a Mac takes it from `launchctl setenv`; a payload built with `FP_ONBOARDING=always` behaves so by itself |
| `FPUI_ONBOARDING_AUDIO=off` | both | the backdrop without its music; `drone`, `pad` or `deep` plays an earlier synthetic graph (`lib/demo-audio.ts`) |
| `FPUI_ONBOARDING_SUN` | both | the backdrop (`lib/demo-sun.ts`): `star` (default, docs/onboarding-star.md), `clip=<path>` another clip, `sun_red=0` its colors as rendered; `detail` two passes without a clip, also the fallback; `source`, `1080`, `1440` one pass from a source of that size. After a level: `size=WxH`, `fps=N`, `shader=<path>` and the shader's own options (`sun_freeze=20` pins its clock for captures) |
| `FPUI_GLASS_START_LOG=1` | Windows | the start-up trace: `[start]` lines of the host and of the page on one clock (KNOWN-ISSUES 48) |
| `FPUI_GLASS_START_COVER=0`, `FPUI_START_ANIM=1` | Windows | onboarding's start without its cover, as before (KNOWN-ISSUES 48); the system's opening animation again, with frames of the whole window missing (51) |

**The window: size, shape, fullscreen**

| Variable | Platform | |
|---|---|---|
| `FPUI_GLASS_WINLOG=1` | both | every call of the page's that sizes the window or sets its limits (`2`: also what it reads through a toggle), and a `window_frame_glide_end` line for every glide that waited |
| `FPUI_GLASS_GLIDE_END=timer` | both | a glide of the window answers when its duration is over, not when the window has stopped, as before (KNOWN-ISSUES 59) |
| `FPUI_GLASS_CURTAIN_WAIT=fade`, `FPUI_GLASS_SHAPE_SETTLE=<ms>` | both | the dark between two files waits its whole 80 ms fade; how long the window waits after the picture's shape changed (8) (`dev/open-timing.ts`, KNOWN-ISSUES 111) |
| `FPUI_RESIZE_SYNC=0` | macOS | onboarding's backdrop does not hold the first frame of a new window size for the window's own, as before (KNOWN-ISSUES 45) |
| `FPUI_LIVE_FOLLOW=0` | macOS | through a live resize the picture is placed by the page a frame behind the window, as before (KNOWN-ISSUES 75) |
| `FPUI_MORPH_LOG=1`, `FPUI_MORPH_PAGE=1` | macOS | the mini player's ways and the fit to a shape (`morph.m`): every step on stderr; the hidden page's views sized with each step, as before (KNOWN-ISSUES 83) |
| `FPUI_MORPH_EASE=inout`, `FPUI_MORPH_FIT_SETTLE=<frames>` | macOS | the fit eased in and out, as before; the on-time display frames it waits for before its first step (1) (KNOWN-ISSUES 112) |
| `FPUI_MORPH=0`, `FPUI_MORPH_LOG=1`, `FPUI_MORPH_SYNC=handler`, `FPUI_MORPH_EASE=inout` | Windows | the same ways (`windows/morph.rs`, KNOWN-ISSUES 84): off; every step on stderr; each step waiting in `WM_WINDOWPOSCHANGING`, as before; the fit eased in and out, as before (110) |
| `FPUI_FIT_PICTURE=0` | Windows | after a way the cover comes down with the page's first frame whatever picture its glass composites, as before (KNOWN-ISSUES 108) |
| `FPUI_GLASS_FIT_EXACT=0` | Windows | the frame's border guessed from the viewport and a fit's sides rounded apart, as before (KNOWN-ISSUES 109) |
| `FPUI_SHAPE_GUARD=0`, `FPUI_TOP_PRESS=0` | Windows | with the shape held, a double-click on the top or bottom border maximizes vertically, as before (KNOWN-ISSUES 38); a press on the top sizing border goes to the page first, as before (47) |
| `FPUI_RZ_PACE=0` | Windows | a live resize's step goes out on the first refresh after its work, as before (`windows/pace.rs`, KNOWN-ISSUES 88) |
| `FPUI_RZ_DRIVE`, `FPUI_RZ_LOG=<file>` | Windows | a stand-in for a drag of an edge (`edge=all`; `coalesce=0` applies every place of its pointer in turn), its lines (`windows/rz.rs`) |
| `FPUI_NC_DRIVE` | Windows | `grid[:tlrbc]`: what a pointer gets along the edges and corners, point by point; `press:<edge>,<px inside>,<px dragged>`: a posted press, a drag and a release (`windows/rz.rs`; lines in `FPUI_RZ_LOG`) |
| `FPUI_RESIZING=0` | Windows | no window subclass: no `resizing` events and no `FPUI_FS_ANIM` landing |
| `FPUI_FS_ANIM` | macOS | fullscreen's transition (`src/macos/fullscreen.rs`): `custom` (default) the live window grows and shrinks, the picture playing; `1` AppKit's snapshot animation; `0` Skathi's fade through black |
| `FPUI_FS_ANIM` | Windows, `sklayer` | `1` (default) the video's visual animated by DirectComposition, the chain resized once at the end; a number sets the ms (220); `0` the page's fade through black. When the interface comes back: `window-transition.ts` `barsReturn` (KNOWN-ISSUES 14, 27, 33) |
| `FPUI_FULLSCREEN` | macOS | `window`: fills the screen in its own Space; `native`: a Space of its own, whose entry freezes the picture for 130–280 ms. Unset, the viewer's setting (off, so `window`). `FPUI_FS_WINDOW_MS`: its length (350; 0 at once). `FPUI_GLASS_FS_LATE=<ms>`: the page's request that much later (KNOWN-ISSUES 40) |
| `FPUI_FS_TEST=<what>@<ms>,…` | macOS | in-process steps (`src/macos/fullscreen.m` `fp_test`): `menu`, `hide`, `unhide`, `space`, `native`, `window`, `frame:x:y:w:h`, `info`, `menuitems`, …; `sweep:<w>:<h>:<ms>[:<hz>[:live\|drag]]` a resize, `drag` taken by the host for a drag of an edge (KNOWN-ISSUES 89); for the settings' window `wins`, `key1`, `key2`, `move2:<dx>:<dy>`, `size2:<w>:<h>`, `close2`, `cmdw` |
| `FPUI_FS_MOVE=window` | macOS | the custom way in steps the window's frame instead of animating the video layer (KNOWN-ISSUES 31, 32) |
| `FPUI_FS_DOCK`, `FPUI_FS_FILELOG=0`, `FPUI_FS_DOCK_SIM=1` | macOS | the Dock left standing over a fullscreen window after a swipe between Spaces: `auto` (default) swaps the presentation options and last lifts the window over the Dock, `options` no lifting, `level` lifted from the start, `off` the request alone. Each step is a line in `fullscreen.log` of the data folder unless `FPUI_FS_FILELOG=0`; a simulation |
| `FPUI_FS_HOLD`, `FPUI_FS_EXIT=system`, `FPUI_FS_LOG=1` | macOS | the size mpv draws at during the transition (`old`, `final`, `none`), AppKit's animation on the way out, the steps on stderr |
| `FPUI_SHOW_WAIT=0` | macOS | the page is shown at a transition's end at once, not when its glass has the new size's picture, as before (KNOWN-ISSUES 107) |
| `FPUI_FS_LAND=late`, `FPUI_FS_FLUSH=0` | Windows, `sklayer` | the way out's landing as before: the picture's place committed after the window has moved (KNOWN-ISSUES 53); no wait for the compositor's frame boundary before the window moves (35) |
| `FPUI_PINCH`, `FPUI_PINCH_SPACING`, `FPUI_PINCH_LOG=1`, `FPUI_PINCH_DRIVE` | macOS | a trackpad pinch as the window's size (`src/macos/pinch.{rs,m}`): `page` leaves it to the page, as before; the least time between two frames as a part of a refresh (0.5); every event and frame; a stand-in for the trackpad, `at=<ms>,hz=<n>,seq=<scale>:<ms>/…[,noise=<f>][,alt=1][,late=<ms>][,from=<x>:<y>][;…]` |
| `FPUI_PTR_TEST=1`, `FPUI_PTR_WHEEL_INVERTED=1` | both; macOS | the pointer fed in process and the window's real cursor read back as `[ptr]` lines (`src/macos/ptrtest.m`, `windows/rz.rs` `test_pointer`), by the steps `hptr:<move\|down\|up\|drag\|exit>:<where>` and `hsweep[:hover]`; `hptr:swipe…` and `hptr:notch` feed a scroll (macOS), `hptr:read:<where>` only reads (Windows). The second marks its wheel events as natural scrolling does |

**Steps of `FPUI_GLASS_SEQ=<step>@<ms>,…`** worth knowing (both systems unless said; `FPUI_GLASS_SEQ_DIR` is the folder
of the files `open:` names; no comma or `@` inside a step):

| Step | |
|---|---|
| `in`, `out` | the page's own fullscreen toggle |
| `open:<file>`, `unload`, `unload:context`, `props:<name>\|<name>` | a file through `loadFiles`; mpv ended now, as the timer does it; those properties' values, one `[props]` line |
| `calls`, `ctime`, `forms`, `wheellog:<ms>` | the host's calls counted, their time on the page's thread; every control's box, to compare two builds; the wheel's deltas as the page got them |
| `accent:<id\|system\|own>`, `accent:own=<hue>/<level>`, `accent:system=#rrggbb` | an accent chosen as its swatch chooses it, the last after a made-up report of the system's color |
| `upscale:<mode>`, `animemodel:<fast\|detail\|neural>`, `rtxhdr:<on\|off>`, `upscalescope:<file\|folder>`, `vtlog:<ms>` | the upscaler as the picture panel sets it (`off`, `video`, `anime`, `rtx`, `intel`, `apple`); `[upscale]` lines, with every render call past 300 ms (`src/render_watch.rs`); a `[vtsr]` line a second of what the `vtsuperres` filter says |
| `neural:<install\|cancel\|remove>`, `neurallog:<ms>` | AnimeJaNai's download and deletion; a `[neural]` line a second |
| `motion:<on\|off>`, `motionlog:<ms>` | smooth motion; a `[motion]` line a second |
| `win:top`, `win:untop` | the window over other apps' without being made active: a run with `SK_WINDOW_FOCUS=never` opens behind everything and Skathi keeps such a window drawing while covered, which hides what a covered window does (KNOWN-ISSUES 63) |
| `queue:<add=…\|save=…\|play=<n>\|entry=<n>\|next\|prev\|log>` | the queue and the saved playlists, through their buttons' functions |
| `link:<url>`, `tlog:<ms>`, `thost:<fn>\|<json>` | a link as the link box submits it; a `[torrent-seq]` line of the torrent's state every `<ms>`; a call of `host/torrents.ts` (`;` for a comma) |
| `cast:<to=cast\|to=dlna\|toggle\|seek=<s>\|link\|link=<cause>\|state\|end>` | casting through the page's own functions, starting no search; `[cast-seq]` lines |
| `airplay:probe` (macOS) | the route picker made and placed over `[data-cast-anchor]`, never pressed, read back and taken away: one `[airplay-seq] probe` line. Nothing is detected or browsed |

## The settings in a window of their own

In a small player and in the mini player the settings open in a system window with a title bar
(`app/src/lib/components/SettingsHost.svelte`); elsewhere they are the sheet inside the player's window. The rule and
its reasons are in `docs/rules/ui-surfaces.md`.

**The threshold.** `SETTINGS_NEED.min` (`app/src/lib/settings/need.ts`) is 532x414: the smallest sheet in which nothing
is cut, a player of 580x490 with `Dialog`'s margins. It was found with

```sh
FPUI_HIDDEN=1 FPUI_GLASS_SETTINGS=sheet \
  FPUI_GLASS_SETTINGS_SEQ="audit:1000x490;1000x480;580x490;572x490;580x482;480x320@2500" …
```

which opens every section in each of the 3 languages at each player size and checks by their boxes: no control past its
page's side, the menu of sections not scrolling, the head whole, the page at least as tall as its tallest row with the
fade under it.

**After any change of the settings' layout** (a row added to a page, a new section) it is run again with
`1000x660;828x600;828x490;580x490;572x490;580x482;820x482`: nothing cut at the first four and a cut at the last three
means the number still holds. A cut at 580x490 or 828x490 means the need grew: larger sizes are tried until one is clean,
and its "sheet-room" goes into `need.ts`.

**What the window costs and does** (macOS, a film playing): it opens in 71–77 ms at the median against the sheet's
30–31, drops no frame to speak of, holds 63–77 MB while open, and does not grow over 30 openings. Escape clears a search
first, then closes, and does nothing on the shortcuts page; Cmd+comma from the player brings the window forward; Cmd+W
closes the settings only. Entering fullscreen closes it and the settings become the sheet, on the same section; it stays
where it is when the player moves or becomes the mini player (KNOWN-ISSUES 103). On Windows it was run at 150 %
(KNOWN-ISSUES 62); the window is not owned there, because an owned window dropped the owner's always-on-top.

Not checked: typing with a real keyboard and an input method, the shortcut recorder with real keys, a real pointer, a
second display, Spaces with the window open, VoiceOver.

## The version of a build

A build has one version, given once, as `FP_VERSION` in the environment of the payload's build (`build-macos.sh`,
`build-windows.sh`, or `bun run payload` in `app/`):

```sh
FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh       # Windows: build-windows.sh
```

It is written into the payload, and Settings, General, About and the issue report show it. The same number then goes to
`bundle-macos.sh` and to `vpk pack -v`. A build without the variable says "Version 2.0.0" (`app/sk.config.json`) and is
not one to package.

`scripts/payload-version.mjs` is the whole of it. `publish` (what `bun run payload` runs) checks the value
(`MAJOR.MINOR.PATCH` with an optional prerelease, no `v`, no build metadata), hands `sk` a copy of `sk.config.json` with
that version (`app/.skathi/sk.config.build.json`, ignored by git, removed after the build) and reads the version back:
the tracked file is never written. `check VERSION [app.skpk]` exits 1 when a payload carries another version:
`bundle-macos.sh` runs it first, and on Windows it is step 4 below. `read [app.skpk]` prints the version.

## Build and package (macOS)

1. `scripts/build-macos-libs-v2.sh`, then `FP_VERSION=2.0.0-beta.N src-skathi/scripts/build-macos.sh`.
2. `src-skathi/scripts/bundle-macos.sh OUT 2.0.0-beta.N` lays out `OUT/Frame Player 2.app`: `FramePlayer2` in `MacOS`,
   `src-skathi/lib` in `Frameworks`, the FFmpeg command-line tool casting uses in `Helpers`, the resources, `app.skpk`,
   `icons/icon.icns` and the MoltenVK ICD file in `Resources`. It fails if the payload carries another version, if any
   Mach-O links outside the bundle and the system, or if the tool does not run from the bundle or is not the LGPL build.
   The `Info.plist` says why the player uses the local network (`NSLocalNetworkUsageDescription`) and which Bonjour
   services it browses (`NSBonjourServices`): the system's prompt appears at the first search for a television.
3. `vpk pack -u FramePlayer2 -v 2.0.0-beta.N -c osx-arm64-stable -r osx-arm64 -e FramePlayer2
   -p "OUT/Frame Player 2.app" --packTitle "Frame Player 2" --bundleId app.frameplayer2
   --icon src-skathi/icons/icon.icns --signAppIdentity <Developer ID Application>
   --signInstallIdentity <Developer ID Installer> --signEntitlements
   src-skathi/frameplayer2.entitlements --notaryProfile <notarytool profile>` (vpk 1.2.161):
   signs deep with the hardened runtime, notarizes and staples the app and the `.pkg`.
4. vpk's `.pkg` offers an install for all users, into a root-owned `/Applications` bundle whose first update asks for a
   password. Make it per-user (`scripts/pkg-per-user.sh`): expand it, set `enable_localSystem="false"` in
   `Distribution`, flatten, `productsign --timestamp` with the Developer ID Installer, `notarytool submit --wait`,
   `stapler staple`.
5. The disk image, from the same feed: `DMGBUILD=<venv>/bin/dmgbuild src-skathi/scripts/dmg-macos.sh FEED
   "Frame Player 2.dmg" <Developer ID Application> <notarytool profile>` (`pip install dmgbuild` in a virtualenv). It
   takes the bundle out of vpk's `*-Portable.zip` (`UpdateMac` and `sq.version` inside), lays it out with
   `../scripts/dmg-settings.py`, signs, notarizes and staples. A copy dragged to `/Applications` or `~/Applications`
   updates without a password; one run from the image or translocated keeps the download and does not apply it
   (KNOWN-ISSUES 30). The background is drawn by `site/tools/dmg-background.mjs` against the site's dev server, and
   committed.

`.github/workflows/release-v2.yml` runs these steps; the signing identities and the notarytool profile come from
`scripts/ci-keychain-macos.sh`, and `dmg-macos.sh` and `pkg-per-user.sh` take `NOTARY_KEYCHAIN` for a profile outside
the default keychain. The entitlements are `allow-unsigned-executable-memory` only: it covers LuaJIT and
JavaScriptCore's MAP_JIT alike (the file says how that was measured).

## Build and package (Windows)

`scripts/build-windows.sh` is steps 1 to 3 in one, from Git Bash.

1. `bun install --frozen-lockfile` in `app/`.
2. `FP_VERSION=2.0.0-beta.N bun run payload` in `app/`.
3. `cargo build --release` in `src-skathi/`, with clang-cl on `PATH` for Skathi's C++ parts. The FFmpeg SDK (`include`,
   `lib`) is looked for in `src-skathi/ffmpeg` and `libclang.dll` in `src-skathi/tools` (`.cargo/config.toml`);
   `FFMPEG_DIR` and `LIBCLANG_PATH` name other folders (LLVM's own: `C:\Program Files\LLVM\bin`). `node
   src-skathi/scripts/libs-v2.mjs fetch windows` unpacks the library set, `lib-win/` and `ffmpeg/`. The build script
   stops with a message naming the variables when it finds no SDK.
4. A folder laid out as an install, `scripts/layout-windows.sh`: the exe as `FramePlayer2.exe`, everything in the set's
   `lib-win/` (`libmpv-2.dll`, the seven FFmpeg DLLs it and the thumbnail decoder share, `ffmpeg.exe` for casting, the
   MSVC runtime they link), `app.skpk` and `resources/`. `app.skpk` beside the exe is what makes it an installed copy.
   Then `node src-skathi/scripts/payload-version.mjs check <version> <folder>/app.skpk`: nothing else on Windows holds
   the payload to the number `vpk` is given.
5. `vpk pack -u FramePlayer2 -v <version> -c win-x64-stable -r win-x64 -e FramePlayer2.exe
   --packTitle "Frame Player 2" --packAuthors "Frame Player" --shortcuts Desktop,StartMenuRoot
   --icon src-skathi/icons/icon.ico -p <folder> -o <releases>` with vpk 1.2.161, the version `Cargo.toml` pins the crate
   to. Without `-r win-x64` vpk packs for x86. Nothing is signed.

`release-v2.yml` runs the same steps, and signs the files through `scripts/pack-windows.sh` (docs/v2-beta-release.md,
"Signing on Windows"). The library set is built by `scripts/build-windows-libs.ps1` (mpv's own Windows CI
recipe, pinned by `patches/windows-libmpv.txt` and `patches/windows/libs.lock`), in CI by `windows-libs-v2.yml`, which
runs the host's clippy and tests against it and publishes it when they pass (docs/v2-beta-release.md, "The libraries").
On a machine of one's own it needs Visual Studio with the C++ tools and its own Clang (a standalone LLVM is dropped from
`PATH`), NASM, Python, ninja and meson at the recipe's version, and builds into `src-skathi/lib-win` and
`src-skathi/ffmpeg`. Every other change to the crate gets clippy and the tests from `rust-v2.yml`, on both systems.

`src/windows/velo.rs` is the Velopack side: its hooks run at the start (`app::main`), so an
install, an update and an uninstall do their part and exit before a window is made.

**Not checked on Windows**, as far as the notes of the earlier runs say (what has been run since is in KNOWN-ISSUES):

- a CPU without AVX2; a touch screen (a finger on the top sizing border, a drag of the title bar, a tap on the controls);
- a drag of the seekbar or the volume that leaves the window or ends outside it, and the first click on the window while
  another app is in front: the runs have no synthetic input;
- the progress on the taskbar button; an update's new desktop shortcut for a copy installed without one;
- a change of the system's accent while the player runs, a gray accent, the background's automatic color;
- the CJK font list for controls in `Overrides.svelte` measured as no longer needed (KNOWN-ISSUES 58): it may go after
  one look at onboarding's panel in Chinese.
