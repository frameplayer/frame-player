# Player benchmarks: CPU, memory and GPU against other players

What Frame Player costs to run next to the players people already have,
measured on 2026-12-12 on one Mac and one Windows PC. This is the baseline for
comparing later versions and the source of the landing page's charts.

All numbers are also in two CSV files:
- [`benchmarks/2026-12-12-playback.csv`](benchmarks/2026-12-12-playback.csv):
  one row per player, clip and window size, plus idle and paused; it also has
  the large-window cells, the GPU columns and the cold-cache rows.
- [`benchmarks/2026-12-12-first-open.csv`](benchmarks/2026-12-12-first-open.csv):
  the one-off cost of opening a file for the first time.

**Contents:** [Summary](#summary) ·
[Playback in a window](#playback-in-a-window) ·
[Playback in fullscreen](#playback-in-fullscreen) ·
[Compositor load](#compositor-load) · [Idle and paused](#idle-and-paused) ·
[First open of a file](#first-open-of-a-file) ·
[Does the window size matter?](#does-the-window-size-matter) ·
[How it was measured](#how-it-was-measured) · [Reading the numbers](#reading-the-numbers) ·
[Charts for the landing page](#charts-for-the-landing-page)

## Summary

- **Windows:** once a file has been opened before, Frame Player 2 plays 4K HEVC
  at **3–7 % of one core and ~300–330 MB**. That puts it in the same group as the
  players that decode on the GPU (VLC 1–3 %, Media Player ~3 %, mpv with hardware
  decoding ~3 %, MPC-HC 7–8 %). It costs about a third of version 1 (11–15 %).
  Players that decode in software by default use 53–65 % (PotPlayer, mpv).
  Idle with no file, Frame Player 2 uses 0.5 % and ~100 MB; version 1 uses 6 % and ~200 MB.
- **macOS:** every player built on mpv lands at 21–42 %: Frame Player 2,
  Frame Player 1, IINA and mpv with hardware decoding. Frame Player 2 (~30 %) is
  mpv's own cost (24–26 %) plus a few points for the interface. Players with
  their own renderers are cheaper:
  - QuickTime: 8 %;
  - VLC: 14–16 %;
  - Infuse: 14–26 %.

  Memory on 4K is ~1.1–1.3 GB, close to IINA (1.2–1.4 GB). In a window, the
  compositor (WindowServer) adds about 15–20 points for Frame Player,
  against 10–20 for the others (Elmedia: 37). In fullscreen that drops to 7–9.
- **Opening a file for the first time** builds the seekbar storyboard:
  - 4K: about 80–120 s at ~200 % of one core;
  - 1080p: 20–40 s.

  This happens once per file. Later opens read the cache, except for files in a
  folder excluded from history, which are kept private and never cached.

## Playback in a window

The window is 960 wide: about 959×401 pt on macOS, where players fit the
window to the 2.39:1 picture, and a 960×540 DIP client area on Windows.

CPU is % of one core (macOS) or of one logical processor (Windows); 100 % = one fully busy core. RAM is MB: physical footprint on macOS, private working set on Windows. Each cell is the mean of two runs. † = the two runs differ by more than 20 %. ¹ = decodes video in software. Frame Player rows are measured with the seekbar storyboard already cached; the first open of a file is a separate cost, see below.

### macOS

| Player | CPU 1080p | CPU 4K SDR | CPU 4K HDR | RAM 1080p | RAM 4K SDR | RAM 4K HDR |
|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 29 | 32 | 32 | 678 | 1090 | 1130 |
| **Frame Player 1.53.1** | 32 | 34 | 32 | 616 | 936 | 964 |
| QuickTime Player 10.5 | 7.5 | 8.1 | 7.7 | 116 | 228 | 232 |
| IINA 1.5.2 | 21 | 24 | 24 | 799 | 1222 | 1294 |
| VLC 3.0.20 | 16 | 16 | 14 | 388 | 618 | 620 |
| mpv 0.40, hwdec | 21 | 24 | 25 | 444 | 810 | 1027 |
| mpv 0.40, defaults ¹ | 38 | 168 | 171 | 518 | 1410 | 1496 |
| Elmedia Player 8.24 | 45 | 63† | 68† | 610 | 900† | 878† |
| Infuse 8.5.9 | 24 | 26 | 14 | 584 | 1102 | 531 |

### Windows

| Player | CPU 1080p | CPU 4K SDR | CPU 4K HDR | RAM 1080p | RAM 4K SDR | RAM 4K HDR |
|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 9.6† | 4.7† | 6.1† | 244† | 298† | 302† |
| **Frame Player 1.52.0** | 9.7† | 12 | 14† | 275† | 346 | 347† |
| Media Player 11.2512.10.0 | 2.5 | 3.0 | 3.3 | 125 | 230 | 242 |
| VLC 3.0.23 | 2.0 | 1.2 | 2.9† | 79 | 211 | 216† |
| MPC-HC 2.8.2 | 4.2 | 7.4 | 7.9 | 138 | 222 | 235 |
| mpv 0.41, hwdec | 3.7 | 3.3 | 3.3 | 93 | 162 | 163 |
| mpv 0.41, defaults ¹ | 15 | 60 | 65 | 164 | 727 | 730 |
| PotPlayer 26.10.21.0 ¹ | 14 | 55 | 56 | 194 | 866 | 879 |

## Playback in fullscreen

Native fullscreen: 1728×1084 pt on macOS, and 3840×2160 px (2560×1440 DIP) on
Windows. The units are the same as above.

### macOS

| Player | CPU 1080p | CPU 4K SDR | CPU 4K HDR | RAM 1080p | RAM 4K SDR | RAM 4K HDR |
|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 30 | 30 | 29 | 789 | 1196 | 1298 |
| **Frame Player 1.53.1** | 42 | 42 | 41 | 1034 | 1348 | 1369 |
| QuickTime Player 10.5 | 8.4 | 8.5 | 8.9 | 131 | 258 | 252 |
| IINA 1.5.2 | 31 | 32 | 33 | 1089 | 1400 | 1381 |
| VLC 3.0.20 | 16 | 15 | 14 | 456 | 674 | 676 |
| mpv 0.40, hwdec | 24 | 26 | 26 | 608 | 991 | 1069 |
| mpv 0.40, defaults ¹ | 39 | 143 | 157 | 698 | 1512 | 1620 |
| Elmedia Player 8.24 | 45 | 46 | 46 | 730 | 880 | 832 |
| Infuse 8.5.9 | 25 | 26 | 14 | 656 | 1068 | 580 |

### Windows

| Player | CPU 1080p | CPU 4K SDR | CPU 4K HDR | RAM 1080p | RAM 4K SDR | RAM 4K HDR |
|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 4.8† | 4.0† | 7.2 | 243† | 328† | 332 |
| **Frame Player 1.52.0** | 14† | 12† | 12 | 293† | 374† | 381 |
| Media Player 11.2512.10.0 | 2.7 | 3.2 | 2.7 | 127 | 230 | 241 |
| VLC 3.0.23 | 1.9 | 2.1 | 3.2 | 108 | 242 | 245 |
| MPC-HC 2.8.2 | 5.4 | 7.2 | 7.5 | 144 | 225 | 235 |
| mpv 0.41, hwdec | 3.6 | 3.1† | 3.2 | 96 | 167† | 164 |
| mpv 0.41, defaults ¹ | 18 | 62 | 61 | 168 | 731 | 733 |
| PotPlayer 26.10.21.0 ¹ | 16 | 54 | 53 | 239 | 906 | 920 |

## Compositor load

**Why this table exists:** a player can hand frames to the system compositor
(WindowServer on macOS, DWM on Windows), and that work is charged to the
compositor, not to the player. "+comp." is the compositor's CPU above a
no-player baseline taken in the same run. "CPU + comp." is the fairer total.
The clip is 2160p HEVC SDR.

### macOS

| Player | +comp. S | +comp. L | +comp. FS | CPU + comp. S | CPU + comp. FS |
|---|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 20 | 19 | 6.8 | 51 | 36 |
| **Frame Player 1.53.1** | 15 | 15 | 8.8 | 49 | 50 |
| QuickTime Player 10.5 | 13 | 10 | 2.0 | 21 | 10 |
| IINA 1.5.2 | 17 | 17 | 12 | 41 | 44 |
| VLC 3.0.20 | 15 | 16 | 14 | 31 | 30 |
| mpv 0.40, hwdec | 14 | 14 | 5.2 | 38 | 31 |
| mpv 0.40, defaults ¹ | 16 | 15 | 1.3 | 184 | 144 |
| Elmedia Player 8.24 | 37 | 36 | 30 | 100 | 76 |
| Infuse 8.5.9 | 14 | 13 | 3.7 | 40 | 30 |

### Windows

| Player | +comp. S | +comp. L | +comp. FS | CPU + comp. S | CPU + comp. FS |
|---|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 0.7 | 7.2 | 1.1 | 5.4 | 5.1 |
| **Frame Player 1.52.0** | 3.3 | 1.1 | 3.5 | 15 | 16 |
| Media Player 11.2512.10.0 | 2.1 | 6.5 | 0.0 | 5.1 | 3.2 |
| VLC 3.0.23 | 1.3 | 1.2 | 1.4 | 2.5 | 3.5 |
| MPC-HC 2.8.2 | 5.2 | 1.1 | 9.0 | 13 | 16 |
| mpv 0.41, hwdec | 2.6 | 0.8 | 2.1 | 5.9 | 5.2 |
| mpv 0.41, defaults ¹ | 3.8 | 3.8 | 1.4 | 64 | 63 |
| PotPlayer 26.10.21.0 ¹ | 4.9 | 2.9 | 2.5 | 60 | 57 |

The Windows compositor columns are noisy at 240 Hz: read them as an indication.

## Idle and paused

"Idle" is the player launched with no file. "Paused" is the 1080p clip paused
in the window.

### macOS

| Player | Idle CPU | Idle RAM | Paused CPU | Paused RAM |
|---|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 3.3 | 121 | 4.2 | 308 |
| **Frame Player 1.53.1** | 4.9† | 218† | 4.7 | 328 |
| QuickTime Player 10.5 | 0.1 | 66 | 0.1 | 120 |
| IINA 1.5.2 | 0.2 | 130 | 0.1 | 666 |
| VLC 3.0.20 | 0.0 | 62 | 2.2 | 406 |
| mpv 0.40, hwdec | 0.3 | 56 | 0.3 | 240 |
| mpv 0.40, defaults ¹ | 0.3 | 55 | 0.3 | 320 |
| Elmedia Player 8.24 | 0.5 | 46 | 4.0 | 440 |
| Infuse 8.5.9 | 1.7 | 84 | 3.0 | 370 |

### Windows

| Player | Idle CPU | Idle RAM | Paused CPU | Paused RAM |
|---|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 0.5 | 101 | 0.3 | 245 |
| **Frame Player 1.52.0** | 6.2 | 200 | 6.1 | 270 |
| Media Player 11.2512.10.0 | 0.0 | 56 | 0.0 | 124 |
| VLC 3.0.23 | 0.0 | 16 | 0.3 | 82 |
| MPC-HC 2.8.2 | 0.0 | 6 | 0.5 | 142 |
| mpv 0.41, hwdec | 0.0 | 44 | 0.0 | 95 |
| mpv 0.41, defaults ¹ | 0.0 | 44 | 0.0 | 168 |
| PotPlayer 26.10.21.0 ¹ | 0.0 | 82 | 0.2 | 224 |

## First open of a file

These rows start from an empty cache and use the S window.

| | Clip | Time until the storyboard is written | Extra CPU (core·s) | Peak | Steady after |
|---|---|--:|--:|--:|--:|
| **macOS** Frame Player 2 | 1080p H.264 | ~42 s | 42 | 160 % | 32 % |
| | 2160p HEVC SDR | ~114 s | 181 | 221 % | 32 % |
| | 2160p HEVC HDR10 | ~120 s | 195 | 260 % | 33 % |
| **macOS** Frame Player 1.53.1 | 2160p HEVC SDR | ~98 s | 160 | 224 % | 34 % |
| **Windows** Frame Player 2 | 1080p H.264 | 20 s | 22 | 229 % | 11 % |
| | 2160p HEVC SDR | 79 s | 144 | 224 % | 3 % |
| | 2160p HEVC HDR10 | 84 s | 165 | 237 % | 4 % |
| **Windows** Frame Player 1.52.0 | 1080p H.264 | 20 s | 33 | 253 % | 8 % |
| | 2160p HEVC SDR | 79 s | 151 | 251 % | 10 % |
| | 2160p HEVC HDR10 | 84 s | 167 | 266 % | 6 % |

- **How the columns were measured:**
  - **Extra CPU** is CPU above the steady level, summed over the burst.
  - **Time on Windows** is when the cache file was written. The CPU settles about 10 s later.
- **Two macOS rows for version 1 are missing.** The 1080p and HDR10 clips were already cached when the trace ran, so their first open could not be captured.
- **The one-off cost is the same in both versions.** It is roughly 2 cores for 1.5–2 minutes per new 4K file.
- **Memory while the storyboard is built** is ~225 MB above steady playback on 4K. The cold-cache Windows rows show this.

### Windows: what a cold cache looks like in the playback cells

These rows come from a separate run that gave Frame Player a fresh data folder
on every launch, so every open was a first open. They are the worst case and
show where the S and L cells land while the storyboard is being built.

| Player | Clip | Cache | CPU S | CPU L | CPU FS | RAM S | RAM FS |
|---|---|---|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 1080p H.264 | prewarmed | 9.6† | 6.7† | 4.8† | 244† | 243† |
| **Frame Player 2 beta.94** | 1080p H.264 | cold | 46 | 1.0 | 13† | 277 | 280† |
| **Frame Player 2 beta.94** | 4K HEVC SDR | prewarmed | 4.7† | 3.3 | 4.0† | 298† | 328† |
| **Frame Player 2 beta.94** | 4K HEVC SDR | cold | 222 | 174 | 6.3 | 523 | 521 |
| **Frame Player 2 beta.94** | 4K HEVC HDR10 | prewarmed | 6.1† | 4.8 | 7.2 | 302† | 332 |
| **Frame Player 2 beta.94** | 4K HEVC HDR10 | cold | 206 | 201 | 6.6 | 535 | 528 |
| **Frame Player 1.52.0** | 1080p H.264 | prewarmed | 9.7† | 13† | 14† | 275† | 293† |
| **Frame Player 1.52.0** | 1080p H.264 | cold | 46 | 12 | 8.6 | 336 | 356 |
| **Frame Player 1.52.0** | 4K HEVC SDR | prewarmed | 12 | 15 | 12† | 346 | 374† |
| **Frame Player 1.52.0** | 4K HEVC SDR | cold | 218 | 164 | 14† | 572 | 592† |
| **Frame Player 1.52.0** | 4K HEVC HDR10 | prewarmed | 14† | 11 | 12 | 347† | 381 |
| **Frame Player 1.52.0** | 4K HEVC HDR10 | cold | 215 | 196 | 11 | 575 | 594 |

## Does the window size matter?

On Windows, barely. On macOS, fullscreen costs Frame Player 1 and IINA
about 10 more points of their own CPU than the window does, while the
compositor's share drops (see [Compositor load](#compositor-load)). The large
window (1600 wide) is in between. Frame Player's three sizes are below; every
other player's are in the CSV.

### macOS

| Player | Clip | CPU S | CPU L | CPU FS | RAM S | RAM L | RAM FS |
|---|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 1080p H.264 | 29 | 31 | 30 | 678 | 723 | 789 |
| **Frame Player 2 beta.94** | 4K HEVC SDR | 32 | 29 | 30 | 1090 | 1145 | 1196 |
| **Frame Player 2 beta.94** | 4K HEVC HDR10 | 32 | 31 | 29 | 1130 | 1196 | 1298 |
| **Frame Player 1.53.1** | 1080p H.264 | 32 | 34 | 42 | 616 | 696 | 1034 |
| **Frame Player 1.53.1** | 4K HEVC SDR | 34 | 34 | 42 | 936 | 1009 | 1348 |
| **Frame Player 1.53.1** | 4K HEVC HDR10 | 32 | 35 | 41 | 964 | 1034 | 1369 |

### Windows

| Player | Clip | CPU S | CPU L | CPU FS | RAM S | RAM L | RAM FS |
|---|---|--:|--:|--:|--:|--:|--:|
| **Frame Player 2 beta.94** | 1080p H.264 | 9.6† | 6.7† | 4.8† | 244† | 241† | 243† |
| **Frame Player 2 beta.94** | 4K HEVC SDR | 4.7† | 3.3 | 4.0† | 298† | 316 | 328† |
| **Frame Player 2 beta.94** | 4K HEVC HDR10 | 6.1† | 4.8 | 7.2 | 302† | 322 | 332 |
| **Frame Player 1.52.0** | 1080p H.264 | 9.7† | 13† | 14† | 275† | 273† | 293† |
| **Frame Player 1.52.0** | 4K HEVC SDR | 12 | 15 | 12† | 346 | 346 | 374† |
| **Frame Player 1.52.0** | 4K HEVC HDR10 | 14† | 11 | 12 | 347† | 346 | 381 |

## How it was measured

### Machines

| | macOS | Windows |
|---|---|---|
| Computer | MacBook Pro, Apple M3 Max (10 performance + 4 efficiency cores), 36 GB | AMD Ryzen 7 9800X3D (8 cores / 16 threads), NVIDIA RTX 5080 (driver 621.47), 32 GB |
| System | macOS 26.5, on AC power, default power mode | Windows 11 Pro 26H1 (build 28000), Balanced power plan |
| Display | built-in 3456×2234 (1728×1117 pt, 2× scale), 120 Hz, SDR desktop | 3840×2160 @ 240 Hz, HDR on, 150 % scale |
| 100 % CPU means | one core | one logical processor |

### Clips

Three 300-second cuts from the same 2025 TV episode, taken from 10:00 of its web
releases. Video is stream-copied, never re-encoded. Audio is AAC stereo 160 kbit/s,
chapters are removed, and the index is at the start of the file.

| Clip | Video | Picture | Bitrate |
|---|---|---|---|
| `1080p-h264` | H.264, 23.976 fps | 1918×802, SDR | ~10.8 Mbit/s |
| `2160p-hevc-sdr` | HEVC Main 10, 23.976 fps | 3840×1606, SDR (BT.709) | ~22.4 Mbit/s |
| `2160p-hevc-hdr10` | HEVC Main 10, 23.976 fps | 3840×1606, HDR10 (PQ, with a Dolby Vision profile 8 configuration) | ~25.7 Mbit/s |

Not covered yet: 1080p HDR, 50/60 fps, AV1 and VP9, 8K, and high-bitrate remuxes.

### Players

| macOS | Version | Windows | Version |
|---|---|---|---|
| Frame Player 2 | 2.0.0-beta.94 | Frame Player 2 | 2.0.0-beta.94 |
| Frame Player | 1.53.1 | Frame Player (portable copy) | 1.52.0 |
| QuickTime Player | 10.5 | Media Player | 11.2512.10.0 |
| IINA | 1.5.2 | VLC | 3.0.23 |
| VLC | 3.0.20 | MPC-HC | 2.8.2 |
| mpv, defaults (`--no-config`) | 0.40.0 | mpv, defaults (`--no-config`) | 0.41.0 |
| mpv, `--hwdec=auto` | 0.40.0 | mpv, `--hwdec=auto-safe` | 0.41.0 |
| Elmedia Player | 8.24 | PotPlayer | 26.10.21.0 (it updated itself before the measured runs) |
| Infuse | 8.5.9 | | |

mpv appears twice on purpose. Its defaults decode in software, and that is what
someone who installs it and opens a file gets. The `hwdec` row is the same
player with GPU decoding turned on. PotPlayer also decodes in software by
default, and it was measured as installed.

### Procedure

**One launch per clip.** Each player opens the clip from the command line. The
harness does what is listed below, then measures three window sizes in a row,
always in the same order:

1. Mute the player and rewind to 0:00.
2. **S**: settle 15 s, then measure 30 s.
3. **L**: settle 8 s, then measure 30 s.
4. **FS**: settle 12 s, then measure 30 s.

After the 1080p clip, the player is also measured **paused** in the S window,
for 20 s. **Idle** is the player launched with no file, settled 10 s and
measured 20 s.

Every player ran twice. The second run went through the players in reverse
order, and each cell is the mean of the two runs. † marks a cell whose two runs
differ by more than 20 % (and by more than 2 points).

**Window sizes are set from outside, through the system's accessibility API,
so every player gets the same size:**

| | S | L | FS |
|---|---|---|---|
| macOS (points) | 960 wide; players lock the window to the video's 2.39:1, giving ~959×401 | 1600 wide, ~1600×669 | native fullscreen, 1728×1084 (VLC 1728×1117) |
| Windows (client area, DIP) | 960×540 | 1600×900 | 2560×1440 DIP = 3840×2160 px |

The pointer is parked away from the window so controls fade out. On Windows it
was moved after Media Player's fullscreen control bar turned out to animate
under the original position.

**State is verified, not assumed.** Two screenshots of the window, 2 s apart,
must differ while playing and match while paused. Each measurement records what
it expected and what it saw. A mismatch removes the cell, and on Windows the
cell is measured again. The final data has no excluded cells. The screenshots
are kept as proof for every cell.

**What is counted:**

| Column | macOS | Windows |
|---|---|---|
| CPU | The player's process group: the app, its children, and processes it is responsible for (WebKit helpers, the system's video decoder service `VTDecoderXPCService`). User and system time, % of one core. | All processes of the player, % of one logical processor. |
| +comp. | WindowServer CPU above a no-player baseline measured in the same run: what compositing the player's window costs the system. | `dwm.exe` CPU above the run's no-player baseline. |
| RAM | Physical footprint of the group (what Activity Monitor shows as Memory), mean over the window, MB. | Private working set of the player's processes, mean, MB. |
| GPU | System GPU utilisation above baseline (in the CSV only: macOS has no reliable per-process GPU time for most apps). | The player's own GPU engine time: 3D, and video decode separately. |

**Audio is muted by the player, never by the system.** System volume and mute
were not touched. Each player was silenced through its own option or its own
volume control, so its audio output still runs.

**Frame Player's storyboard is measured separately.** The first open of a file
builds the seekbar storyboard, which takes 1–2 minutes at about 200 % on 4K. A
viewer pays it once per file, so the playback tables use a prewarmed cache and
the one-off cost has its own table below. The Windows table also keeps the
earlier cold-cache rows: a fresh data folder on every launch, the worst case.

### Traps the harness handles

Players do not always start playing when given a file. Each case below was seen
during dry runs and is handled before anything is measured.

| Player | What it does instead of playing | Handling |
|---|---|---|
| QuickTime Player | Launched with no file, it shows an Open panel instead of a window. With a file, it opens paused. | Idle: the panel is dismissed with Escape and the empty app is measured. With a file: AppleScript `set muted of document 1 to true` and `play document 1`. |
| IINA | Resumes from its saved position. | `--mpv-mute=yes --mpv-resume-playback=no` |
| VLC (macOS) | A first-run "Check for updates?" dialog. Continues from the last position. An already-running copy ignores new arguments. | Dialog answered "Don't Check"; `--macosx-continue-playback=2`; AppleScript `mute`; the player is quit before every launch. `--volume=0` is ignored. |
| VLC (Windows) | Update and privacy prompts; continues playback. | `--mmdevice-volume=0 --no-volume-save --qt-continue=0`; prompts turned off. |
| mpv | Resumes if a watch-later file exists. | `--no-config --mute=yes --resume-playback=no --force-window=yes`. On macOS the window is sized by points, not by `--geometry`, which counts pixels. |
| Elmedia Player | A "Resume playback?" dialog with a countdown. | The "Restart" button is clicked; muted from its Audio menu. |
| Infuse | Resumes silently, with no dialog. Quitting sometimes hangs. | Rewound with its Back 10 s command; volume lowered to zero from its menu; force-quit if needed. |
| MPC-HC | An update-check dialog on first launch. | Answered "No"; `/startpos 00:00:00`; its stored volume was already zero. |
| PotPlayer | An "Auto Update" dialog with only an OK button, which installs an update. `/volume=0` is ignored. | It updated itself from 26.08.19.0 during a dry run, so 26.10.21.0 is what was measured. `/seek=00:00:00`; volume down to 0 %, checked. |
| Media Player | Its control bar never hides, even in fullscreen. | Opened at 0:00 with its own volume slider at zero. Its fullscreen cells include the static bar. |
| Frame Player 1 and 2 | Silently resume any file saved past 15 s, with no setting to turn it off. A file in a folder excluded from history is private, so its storyboard is never cached. Version 1 plays the next file in the folder at the end. | Saved positions cleared before each launch, and Home pressed after opening; the test folder not excluded; volume 0 set in their stored settings. Frame Player 2 ran with its own data folder and with updates not applied. Its mute option was not used, because it turns audio output off entirely. |
| Windows display | Can sleep or dim during a long run. | A helper process asks Windows to keep the display on for the run. On the Mac, `caffeinate` does the same. Power settings were not changed. |

## Reading the numbers

- **CPU alone flatters players that hand the picture to the system.** QuickTime,
  and Infuse on the HDR clip, send frames to the macOS compositor, so part of
  their cost appears as WindowServer time, not theirs. Compare them by
  *CPU + comp.* (`cpu_with_compositor_pct` in the CSV), not CPU alone.
- **Frame Player's window costs the compositor more on macOS.** The window is
  transparent and the interface is a web view over the video. Windowed,
  WindowServer works 14–20 points harder for Frame Player, against 10–13 for
  QuickTime and Infuse and 14–20 for IINA, VLC and mpv. In fullscreen the system shows the video more directly and the
  gap closes.
- **On macOS, the player's own process does most of the work for the mpv-based
  players, not the decoder.** In Frame Player 2's ~30 %, the app process takes
  ~26 % and the system decoder ~4 %. IINA (also mpv) takes 20–28 % in its
  process. The hardware decoder costs every player ~4 %, so the differences come
  from rendering and presentation.
- **Memory on macOS includes mpv's GPU presentation buffers.** About 380–410 MB
  appears whenever mpv presents frames, in bare mpv as much as in Frame Player.
  This is why the mpv family sits near 1 GB on 4K.
- **Window size, and the moment in the clip, are measured together.** The order
  S → L → FS is fixed, so each size also covers a different part of the clip.
  Within one player, a 1–3 point difference between sizes is not a difference
  the size makes.
- **Software decoding dominates where it happens:**
  - mpv's defaults on macOS: ~170 %;
  - PotPlayer and mpv's defaults on Windows: ~55–65 %.

  Those rows measure the decoder, not the player.
- **Elmedia's 4K S cell (macOS)** includes a start-up spike, and its runs
  differ, hence the †. Its L and FS cells are the steady ones.
- **The Windows compositor columns are noisy at 240 Hz.** They carry most of the
  † marks. Treat them as an indication, not a measurement.
- **Two runs agree on most cells.** Where a † marks a Frame Player 2 cell on
  Windows at 1080p, short bursts fell into different window sizes in the two
  runs (17 % against 2 % in S, 1 % against 12 % in L). The storyboard cache was
  untouched in both, so the bursts are something else, still to be found.
- **Idle:**
  - Version 1 uses 5–6 % CPU idle and paused on both systems, and every other
    player is under 2 %.
  - Frame Player 2 removes most of it on Windows (0.5 %), but still uses 3–4 %
    on macOS.
  - Version 1's idle memory on macOS was measured with a real watch history.
    Frame Player 2 had three recent files.
- **HDR output was not checked.** These are resource numbers, not picture
  quality. Whether each player sent HDR to the display or converted it to SDR
  was not verified, so the HDR10 rows compare cost only.

## Charts for the landing page

The landing page should chart **steady playback with a prewarmed cache**, using
`cpu_with_compositor_pct` and `mem_mb` from the playback CSV with `fp_cache` set
to `prewarmed`, or empty for the other players. The S or FS window is the one to
use. A fair chart:

- shows macOS and Windows separately, because the units and the counted processes differ;
- labels software-decoding rows as such (the `decode` column);
- states the clip, the window size and the date.

The first-open cost belongs in the text, not in a bar next to the steady numbers.
