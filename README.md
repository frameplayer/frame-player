<p align="center">
  <img src="src-skathi/icons/icon.svg" width="88" height="88" alt="">
</p>

<h1 align="center">Frame Player 2</h1>

<p align="center">
  A free, open-source video player for Windows and macOS, on <b>libmpv</b>.<br>
  Native now: one process draws the film and the interface, with no browser engine inside.
</p>

<p align="center">
  <a href="https://github.com/frameplayer/frame-player/releases"><img src="https://img.shields.io/github/v/release/frameplayer/frame-player?include_prereleases&filter=v2*&label=beta&color=f0843a" alt="Latest beta"></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS-f0843a" alt="Windows and macOS">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/frameplayer/frame-player?color=f0843a" alt="License: GPL-3.0"></a>
  <a href="https://frameplayer.app/support"><img src="https://img.shields.io/badge/support-%E2%9D%A4-f0843a" alt="Support the project"></a>
</p>

<p align="center">
  <a href="https://frameplayer.app/v2"><b>Website</b></a> ·
  <a href="#install"><b>Download the beta</b></a> ·
  <a href="https://frameplayer.app/plugins">Plugins</a> ·
  <a href="#version-1">Version 1</a> ·
  <a href="https://frameplayer.app/discord">Discord</a> ·
  <a href="https://frameplayer.app/support">♥ Support</a>
</p>

<p align="center">
  <b>English</b> · <a href="README.ru.md">Русский</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=ST4mPw3EGD8"><img src="docs/intro-v2.webp" width="900"
       alt="The Frame Player 2 window: a black hole with a glowing red disk on the screen, the film’s title and the window buttons on top, and a floating glass control bar that blurs the picture behind it; the pointer is on the timeline, with a preview of the chapter “Solar Flare” above it"></a>
</p>

<p align="center">
  <sub><a href="https://www.youtube.com/watch?v=ST4mPw3EGD8">▶ Watch the introduction film on YouTube</a>, 46 seconds.</sub>
</p>

Frame Player 2 plays files, links and torrents. mpv decodes, so formats, hardware
acceleration and HDR are those of mpv, and it draws straight into the interface,
which [Skathi](https://github.com/argon-chat/skathi) renders on the graphics card.
Version 1 kept a web view beside the player for that; version 2 has none.

It is a **beta**: everyday viewing works, and there are still bugs. You can report
one from the player itself, without a GitHub account. It installs beside
[version 1](#version-1) and changes nothing in it.

## Contents

- [What is new in version 2](#what-is-new-in-version-2)
- [Everything else it does](#everything-else-it-does)
- [Install](#install) — [Windows](#windows) · [macOS](#macos) · [Coming from version 1](#coming-from-version-1)
- [Plugins](#plugins)
- [Configuration](#configuration)
- [Hotkeys](#hotkeys)
- [Privacy](#privacy)
- [Building](#building) — [macOS](#macos-1) · [Windows](#windows-1) · [Tests](#tests)
- [Project structure](#project-structure)
- [Version 1](#version-1)
- [Supporters](#supporters)
- [License](#license)

## What is new in version 2

**Lighter.** Processor time, in percent of one core, with what the system spends
drawing the window:

| | Version 1 | Version 2 |
|---|--:|--:|
| Windows, 4K film in fullscreen | 15.9 % | 5.1 % |
| Windows, start screen | 6.2 % | 0.5 % |
| macOS, 4K film in fullscreen | 50.3 % | 36.5 % |

<sub>Beta 94 against 1.52.0 (Windows 11, Ryzen 7 9800X3D, RTX 5080) and 1.53.1 (macOS 26,
M3 Max), 12 December 2026. In a small window on the Mac the two are about even. Other
players and the method: [docs/benchmarks.md](docs/benchmarks.md).</sub>

**Glass that sees the film.** The control bar and the title blur the very frame
behind them. The black bars of a wide film never smear into the glass, and
subtitles under it keep their color. There are Matte and Minimal themes too.

**A bar you can put anywhere.** Besides the bar across the window there is a
floating one: drag it over the picture, and it stays there. Menus and settings
open in windows of their own, past the player's edges, however small it is.

**Skipping intros and credits without chapters.** The player compares an
episode's sound with its neighbor's: the parts that repeat are the intro and the
credits. This happens on your computer. Where there is nothing to compare, the
times come from the open IntroDB and AniSkip databases.

**Smooth motion.** A neural network draws new frames between the film's own, up to
your display's rate. It is off until you turn it on, and it needs a capable
graphics card.

**Upscaling.** RTX and Intel on Windows, Apple's own on macOS 26, or neural
networks of the player's own, one set for films and one for anime. The player
lists only what your computer has.

**Plugins.** A plugin adds a section of its own to the player: your Jellyfin or
Plex server, for example. See [Plugins](#plugins).

**A better mini player.** Pinch to resize it on a Mac, pull up from the timeline
to seek to the second, and push it past the edge of the screen to put it away as a
small tab.

**One queue for everything.** Files, links and torrents stand in one queue, and a
queue can be saved as a playlist.

**Your own file in a room.** Watching together, you can send a film from your disk
to the others directly, from player to player, while it plays.

**Seeking that shows the film.** On a Mac, dragging along the timeline plays the
film under the pointer, frame after frame.

## Everything else it does

What version 1 could do, version 2 does too.

**Playback**

- **Formats** — whatever mpv and FFmpeg decode, with hardware acceleration, 10-bit,
  HDR10, HLG and Dolby Vision. No codec packs.
- **Exact previews** on the timeline, for HDR films in HDR, for links too; chapters
  with their names, and a chapter list.
- **Frame stepping** in both directions, an A–B loop, speed, zoom and pan, saving or
  copying the current frame.
- **Picking up where you left off**: files, links and single torrent episodes. The
  audio and subtitle track you chose is found again in the next episode by
  language, title and codec, not by its number.
- **Subtitle search** on OpenSubtitles by the file's own hash, by title as the
  fallback, and a second subtitle line.

**Sources**

- **Torrents while they download** — a magnet link becomes a queue you can start in
  seconds; the pieces around the playhead come first and the next episode is
  fetched ahead. **Seeding is off by default.** Release feeds over RSS.
- **Links** — anything [yt-dlp](https://github.com/yt-dlp/yt-dlp) resolves, and
  direct stream addresses.
- **Catalog** — films and series with descriptions from TMDB, and their releases from
  a Torznab server of your own (Jackett, Prowlarr); the player ships with no such
  server. It can be switched off.

**Television**

- **Google Cast and DLNA**, and AirPlay on the Mac. What the television can play goes
  as it is; otherwise the file is repackaged, or its video converted while you
  watch.
- The window becomes the remote: the queue, chapters and skip buttons act on the
  television.

**Watching together**

- A six-character code puts players on one timeline: position, pause, speed and
  episode. Drift is corrected by a slight change of speed, not by a seek.
- The server passes the timeline and never the film. You can
  [run your own](services/relay/README.md); the address is a setting. The design is
  in [docs/watch-together.md](docs/watch-together.md).

The interface is in **English, Russian and Simplified Chinese**.

## Install

| Platform | Download | Requirements |
|---|---|---|
| Windows | [Installer](https://frameplayer.app/download/v2/windows) · [portable .zip](https://frameplayer.app/download/v2/windows-portable) | Windows 10 or 11, x64, a graphics card with Direct3D 12 |
| macOS | [Disk image](https://frameplayer.app/download/v2/macos) | macOS 15 or later, Apple silicon |

Every build, with checksums, is also on the
[releases page](https://github.com/frameplayer/frame-player/releases). CI builds them
in the open from this repository, by
[release-v2.yml](.github/workflows/release-v2.yml).

The player updates itself: it downloads a new version in the background and
installs it when you quit.

### Windows

Run the installer. It is signed, and installs for your user alone, without
administrator rights. The portable copy keeps its settings and history in its own
folder and updates itself too.

For a Windows computer with an ARM processor, [version 1](#version-1) has a native
build; version 2 is built for x64 only.

### macOS

Open the disk image and drag **Frame Player 2** to *Applications*. The app is
signed with an Apple Developer ID and notarized.

### Coming from version 1

Version 2 is a separate app with its own settings. Its first-launch setup offers to
copy your watch history, settings, hotkeys and subtitle fonts from version 1; later
the same is in *Settings → General → Import from Frame Player 1*. Nothing there is changed or removed, and your files keep opening in version 1
until you choose otherwise. Downloaded torrents stay in version 1 for now.

## Plugins

A plugin runs isolated from the player: it cannot read your files or your watch
history, and it reaches only the addresses it asked for and you allowed.

- **[The catalog](https://frameplayer.app/plugins)** — every plugin in it was read by a
  person before it was listed.
- **[Make your own](https://frameplayer.app/plugins/docs)** — the documentation, for
  people and for AI agents. The authoring kit is MIT licensed, so a plugin may have
  any license.

## Configuration

Settings has everything common, and a search that knows everyday words. The
player also reads an `mpv.conf` of its own, in mpv's
[format](https://mpv.io/manual/stable/#options):

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\app.frameplayer2\config\mpv.conf` |
| macOS | `~/Library/Application Support/app.frameplayer2/config/mpv.conf` |

A portable copy keeps it in its own folder, under `FramePlayer2-data`.

## Hotkeys

Bound to physical keys, so they work in any keyboard layout, and every one can be
changed in the settings. There are presets close to other players' keys as well.

| Key | Action |
|---|---|
| `Space` / `K` | Play / pause |
| `,` / `.` | Frame back / forward |
| `←` / `→` | −5 s / +5 s (`Shift` — ±1 s, exact) |
| `J` / `L` | −10 s / +10 s |
| `Ctrl`+`←` / `→` | Previous / next chapter (`⌃⌘` on macOS) |
| `0`–`9` | Jump to 0–90 % of the file |
| `Ctrl`+`Z` | Undo a seek (`⌘Z` on macOS) |
| `↑` / `↓` / wheel | Volume |
| `M` | Mute |
| `[` / `]` / `=` | Slower / faster / normal speed |
| `\` | Play faster while held |
| `A` / `Shift`+`A` | Mark / clear an A–B loop |
| `PgUp` / `PgDn` | Previous / next item in the queue |
| `V` / `Shift`+`V` | Subtitles on or off / next track |
| `Z` / `Shift`+`Z` | Subtitle delay ∓ |
| `F` / double click | Fullscreen |
| `P` | Mini player |
| `C` | Picture menu |
| `I` | Media info |
| `O` / `Ctrl`+`L` | Open files / a link (`⌘L` on macOS) |
| `S` / `Shift`+`S` | Save the frame / with subtitles |

## Privacy

No account, no ads, and no report of what you watch. Two things are sent by default
to frameplayer.app, both without an identifier, and each has a switch in
*Settings → About*:

- **A daily report**, at most once on a day you use the player: its version, the
  system and roughly how long ago it was installed.
- **Crash reports**: the version, the system and the place in the code. No file names
  and no log.

The player also checks for updates and for the project's
[news](shared/announce/README.md). The features that need a service ask it for what
you are looking at: a subtitle search sends OpenSubtitles the file's hash, or its
title and episode, and the catalog sends your search to TMDB and to your own release
server.

## Building

Needed on both systems: [proto](https://moonrepo.dev/proto), which installs the
Node.js and bun versions pinned in [.prototools](.prototools), and Rust, whose
version is pinned in the repository. libmpv and FFmpeg are fetched prebuilt. More, with
every developer switch, is in [src-skathi/README.md](src-skathi/README.md).

### macOS

With Xcode and its Metal toolchain:

```bash
node src-skathi/scripts/libs-v2.mjs fetch macos    # once: libmpv, FFmpeg and the rest
src-skathi/scripts/build-macos.sh                  # the interface and the executable
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh dev clip.mp4
```

The last line starts it muted and in the background, with its data in
`src-skathi/runs/dev`.

### Windows

In Git Bash, with LLVM installed for `libclang.dll`:

```bash
node src-skathi/scripts/libs-v2.mjs fetch windows
LIBCLANG_PATH='C:\Program Files\LLVM\bin' src-skathi/scripts/build-windows.sh
```

### Tests

```bash
cd src-skathi/app && bun install && bun run gates    # the interface: types, checks, tests
```

The Rust half's checks are in
[.claude/rules/v2-host.md](.claude/rules/v2-host.md), under "Commands".

## Project structure

Both versions live in this repository, side by side, and share no application code.

| Path | What lives there |
|---|---|
| `src-skathi/app/` | **Version 2's** interface: Svelte 5 and TypeScript |
| `src-skathi/src/` | Version 2's host: Rust, mpv, torrents, casting, plugins |
| `src-skathi/plugin-kit/` | The kit for plugin authors |
| `plugins/` | The plugin catalog |
| `src/`, `src-tauri/` | **Version 1**: Svelte on Tauri 2 |
| `services/` | The watch-together server and the metadata proxy |
| `shared/` | Contracts that more than one side keeps, such as the room's protocol |
| `site/` | [frameplayer.app](https://frameplayer.app) |
| `docs/` | Design notes, measurements, and [docs/rules/](docs/rules/README.md), the rules by area |

[CLAUDE.md](CLAUDE.md) is the index of how the code works and what must not be
broken. What is planned is in [docs/ROADMAP-v2.md](docs/ROADMAP-v2.md), and known
problems are in [src-skathi/KNOWN-ISSUES.md](src-skathi/KNOWN-ISSUES.md).

## Version 1

Version 1 is the stable one, and it stays available:

- Windows: [x64](https://frameplayer.app/download/windows) ·
  [ARM64](https://frameplayer.app/download/windows-arm64)
- macOS: [disk image](https://frameplayer.app/download/macos)

Its features, Homebrew cask, hotkeys and build are described on
[its own page](docs/v1/README.md).

## Supporters

Frame Player is free and will stay free: no paid tier, no ads. These people help keep it that way:

<p>
  <a href="https://github.com/ikcv" title="akbr"><img src="https://github.com/ikcv.png?size=128" width="64" height="64" alt="akbr"></a>
</p>

[akbr](https://github.com/ikcv)

If the player saves you time, [supporting it](https://frameplayer.app/support) puts your name here too.

Questions and ideas are welcome on [Discord](https://frameplayer.app/discord). The author writes about the player on [X](https://x.com/risen_xx).

## License

The application is [GPL-3.0-or-later](LICENSE) licensed: you may use, study,
change and redistribute it, and anything you distribute that is built from it
has to come with the same freedoms and its source. The plugin kit is
[MIT](src-skathi/plugin-kit/LICENSE).

The builds use **libmpv** and **FFmpeg** under the **LGPL v2.1+**, as separate
dynamic libraries that you may replace with your own. The changes made to mpv are
in [src-skathi/patches/](src-skathi/patches/). Torrents use
[librqbit](https://github.com/ikatson/rqbit) (Apache-2.0). Every library, with its
license, is listed in
[THIRD-PARTY-NOTICES.md](src-skathi/THIRD-PARTY-NOTICES.md), which ships inside the
app too.

Frame Player is not affiliated with the mpv, FFmpeg or OpenSubtitles projects.
