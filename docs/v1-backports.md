# Version 1 backports

Improvements found while building version 2 that the shipping player,
version 1, could also use. **This is a list, not a plan.** The priority is
the version 2 beta ([v2-beta-release.md](v2-beta-release.md)); nothing here
is scheduled. Until version 2 graduates, code does not go from the `v2`
branch back to `main` (project decision of 2026-11-23; the one exception
is version 2's release notes, which its release workflow copies to `main`
for the site, as v2-beta-release.md decides). This file is not a rule
about that; it is where an improvement that version 1 could take is
written down instead of being ported on the spot. The items are to be verified in version 1 and ported **together,
later**, in one piece of work.

Each item says what it is, where the evidence is, what it gained on each
system, what could go wrong, and what has to be checked in version 1
before it is ported. Labels as in [native-frames.md](native-frames.md):
**measured**, **from source**, **inferred**, **not checked**. Most of the
evidence was measured in the version 2 port, not in version 1; where an
item was measured in version 1 itself (an isolated copy of 1.48.1 on macOS
and the portable 1.49.1 on Windows), it says so. Machines as in
native-frames.md: an M3 Max with its built-in XDR display, and a Windows 11
desktop with an RTX 5080 and a 3840×2160 240 Hz HDR display.

## 1. A lighter mpv render set, under the viewer's own `mpv.conf`

**What.** Six options as defaults, applied *under* the viewer's
`mpv.conf` so that any key the viewer sets wins: `profile=fast`'s resolved
keys (scalers bilinear, `dither=fruit`), `linear-downscaling=yes`,
`correct-downscaling=yes`, `hwdec-threads=1` (item 3), and peak detection
as decided below. In our notes this set is "f2".

**Evidence.** native-frames.md, "A lighter render set in the port", the
part "The shipping player under the same set": f2 given to version 1 as
`mpv.conf` lines, 3 launches a cell, the installed player's data
checksummed before and after.

**Gain (measured in version 1, f2 against its defaults, 24 fps content,
screen-sized window, no drop in any launch):**

| | 1080p | 2160p PQ / HDR10 | GPU time |
|---|---|---|---|
| macOS 1.48.1 (main process and decoder service) | **−86 MiB** (655 → 569) | **−327 MiB** (1399 → 1072) | 9.3 → 3.3 % and 13.7 → 6.0 % |
| Windows 1.49.1, private bytes over all 13 processes | **−99 MiB** (827 → 728) | **−194 MiB** (1243 → 1049) | 2.30 → 1.85 % and 6.54 → 5.67 % |
| Windows 1.49.1, dedicated GPU memory | −66 MiB (491 → 425) | −219 MiB (1154 → 935) | |

On macOS most of the HDR saving is mpv's own chain at screen size, which
version 1 runs in full (graphics 526 → 322 MiB). The macOS figures leave
out the WebKit helpers, which were not attributed in those runs and do not
read mpv's options (inferred).

**Risk.**
- **The mini player's downscale (Windows, measured in the port).**
  `profile=fast` turns `dscale` from hermite into bilinear. In the port's
  mini player a 4K zone plate then shows faint ghost rings: SSIM 0.862
  against 0.934. Version 1's default `dscale` is hermite too (read back on
  Windows), so the same is expected there (inferred). On macOS the port
  ranked the two the other way (0.546 against 0.509); why is not checked.
  The remedy is to keep `dscale` out of the set, or set hermite
  explicitly. Without `correct-downscaling` the mini player is moiré over
  the whole picture on both systems, so that key must stay.
- **Chroma** (Windows, from source and measured in the port): an unset
  `cscale` follows `scale`, so chroma becomes bilinear too. Lanczos chroma
  overshoots in an unclipped HDR target (peak 2.84 × SDR white on a chroma
  zone plate against 1.87), so this may be a gain; the look on real content
  is not checked.
- **Peak detection.** On Windows the `hdr-compute-peak=auto` line read
  back `false`: version 1 applies `profile=fast` after it (inferred from the
  read-back), so the Windows numbers are without peak detection. On macOS
  it was not read back. Decide whether the set keeps peak detection, and
  measure that variant.
- **Upscaling sharpness**: bilinear against lanczos lost sharpness on a
  1080p zone plate enlarged 2× in the port (SSIM 0.997 → 0.945, Windows).
  The macOS real-content crops (P0 against P1, 40–62 dB) wait for the
  owner's verdict.
- **Delivery.** Send the resolved keys one by one, never `profile=fast`
  itself (a profile sets nine options at once and would override a
  viewer's `scale=` or `dither=` depending on order). Skip any key for which
  `isUserConfKey` is true, as `src/lib/picture-adjust.svelte.ts` does. Keep
  the set apart from the viewer's lines: one refused line makes the player
  drop all of the viewer's lines (measured in the port), and the defaults
  must not go with them.

**Check before porting.**
- The mini player with a 4K zone plate and real content, with `dscale`
  left at hermite, on both systems.
- Every key read back in version 1 after start, on both systems.
- Peak detection on and off, at 2160p PQ/HDR10.
- The real-content crops judged.
- Seeks, frame steps both ways, screenshots and the upscaler with the set
  on (the port showed no change; version 1 not run).
- A viewer's `mpv.conf` that sets some of the keys: theirs wins, the rest
  apply.

## 2. `swapchain-depth=1` on Windows

**What.** One option for version 1's own swap chain, which mpv owns under
`--wid` (`vo=gpu-next`, D3D11). It does nothing in version 2, whose render
API has no swap chain of mpv's (from source).

**Evidence.** native-frames.md, "A lighter render set in the port", the
shipping player's table (the row "f2 + `swapchain-depth=1`").

**Gain (measured in version 1 on Windows, on top of f2, 3 launches a
cell):** **−31 MiB** of dedicated GPU memory at 1080p (425 → 394) and −32
with HDR10 (935 → 903). GPU time unchanged; 24 distinct frames a second,
none skipped; the 99th-percentile frame gap, median of the three launches,
45.9 ms at 1080p and 45.8 ms with HDR10 against f2's 45.4 and 46.3. Three
launches a cell, so these gaps say only that nothing got visibly worse.
macOS: not measured (version 1 also presents through mpv's own swap chain
there, so the option applies; inferred).

**Risk.** One buffer less in flight: pacing under load, at high frame
rates and on slower GPUs may suffer; measured only on one fast GPU, at
24 fps, under the test machine's driver frame cap (224 a second), and only
together with f2.

**Check before porting.** Alone over version 1's defaults; 60 fps content;
a slower GPU and AMD or Intel; seeks and frame steps; on macOS whether it
applies and what it saves.

## 3. `hwdec-threads=1`

**What.** One decoder thread instead of mpv's default of 4 for hardware
decoding. Part of item 1, listed apart because its cost is not picture
quality but decode throughput.

**Evidence.** native-frames.md, "A lighter render set in the port": the
set without it (P2) against the set with it, and the decoder measured
alone outside the port.

**Gain.**
- **Windows** (measured): libmpv alone, `vo=null`, untimed, `d3d11va-copy`,
  3 interleaved rounds: 4K HEVC Main10 HDR10 holds **96 MiB less GPU
  memory** (721 → 625) and 60 MiB less private (448 → 388). In the port the
  same 96 MiB with HDR10, 48 at 4K SDR, 12 at 1080p.
- **macOS** (measured in the port): −114 to −121 MiB at 2160p PQ (malloc
  and the VideoToolbox decoder service), 26 at 1080p, 82 at 4K in the mini
  player; decode cadence unchanged.
- Version 1 itself: not measured apart from f2.

**Risk.** On Windows the 4K HEVC decode rate falls **from 512 to 450 frames
a second (−12 %)**, still about 19× real time on the test GPU; 4K H.264
and software decoding do not change. On a weaker GPU, at 8K or at high
frame rates the margin may be gone. Fewer frames in flight might lengthen
a seek or a step back; not measured. macOS throughput was not measured.

**Check before porting.** Decode throughput on an older or integrated GPU
(AMD, Intel) and on an older Mac; 8K and 4K at 60 fps; seek and step-back
latency against today; that the frame-step hand-over to the software
decoder is unchanged (the port showed it unchanged on Windows).

## 4. The upscaler's memory after it is turned off

**What.** Turning the upscaler (ArtCNN) off may not give its memory back
until mpv's video output is rebuilt. If version 1 shows the same, turning
it off should rebuild the video output, or the viewer keeps paying for a
shader they removed.

**Evidence.** native-frames.md, "A lighter render set in the port", "The
upscaler".

**Gain (measured in the port, not in version 1).**
- **Windows**: the upscaler costs +419 MiB of GPU memory (906 against 487);
  cleared at 14 s through `change-list glsl-shaders clr`, as the frontend
  does, only **36 MiB came back and 383 stayed** to the end of the launch,
  in both runs and in a third launch.
- **macOS**: a shader that drew only the first frames before the frontend
  cleared it left **+500 to +630 MiB** at 12 s on both of the port's routes.
- That libplacebo keeps what a removed hook allocated is inferred.

**Risk.** Rebuilding the video output may show a black frame or a hitch;
not measured. Version 1 may behave differently: it renders through
`vo=gpu-next` with its own swap chain, not the render API.

**Check before porting.** **First, whether version 1 has the problem at
all**: turn the upscaler on, play, turn it off, and read memory on both
systems. Only if it does: the cost and the visible effect of a rebuild at
that moment, and whether it can wait for a pause.

## 5. A portable copy's `veil` window uses the installed player's profile (Windows, issue #81)

**What.** `create_main_window` gives a portable copy its own web view data
directory, but `create_veil` (`src-tauri/src/lib.rs`) sets none, so the
hidden `veil` window opens `%LOCALAPPDATA%\app.frameplayer\EBWebView`, the
installed player's profile, on every portable launch, and creates it on a
machine without an installation (from source). Filed as Frame Player
issue #81.

**Evidence.** native-frames.md, "A lighter render set in the port", the
shipping player's control; [v2-beta-release.md](v2-beta-release.md), "The
pitfall issue #81 shows"; issue #81.

**Gain.** Correctness and privacy, not memory. Measured on Windows: one
control session with the portable 1.49.1 changed 76 files in the
installed player's `EBWebView` (logs, caches, `Preferences`, `Secure
Preferences`, the Session Storage log, GPU cache indexes), no Local
Storage data file and nothing under `%APPDATA%`. macOS: not affected (no
portable build).

**Risk.** Low: the `veil` window holds no state of its own (inferred).
Moving its profile beside the main window's adds a second web view data
folder inside the portable copy's `.data/`, or shares the main window's.

**Check before porting.** That a WebView2 environment can be shared
between the two windows with one data directory, or needs two; a hash of
the installed player's folders before and after a portable run (the test
v2-beta-release.md asks for); that an installed copy is unchanged.

## 6. Torrents: remove `.meta/<hash>` when the prune drops a torrent

Moved from the appendix of [v2-beta-release.md](v2-beta-release.md).

**What.** The prune removes librqbit's `<hash>.torrent` and `<hash>.bitv`
but leaves version 1's own metadata copy in `state`
(`src-tauri/src/torrent/session.rs:546-552`, from source). Remove it as
well.

**Evidence.** v2-beta-release.md, "Torrents", option (b): after
onboarding moves a torrent to version 2, that copy is an orphan, the only
thing the move leaves behind in version 1's cache.

**Gain.** Tidiness on both systems: the copy is small. Version 1 is
correct without it.

**Risk.** Low; the prune is the only writer that should take it away.

**Check before porting.** That nothing else reads `.meta/<hash>` after a
prune (the remembered list, the continue-watching card).

## 7. Torrents: say "moved to Frame Player 2" instead of downloading again

Moved from the appendix of [v2-beta-release.md](v2-beta-release.md).

**What.** A "continue watching" card whose torrent folder is gone re-adds
the torrent from the remembered magnet and downloads it again into version
1's folder (inferred from `src/lib/torrent/remembered.ts:36-38` and
`session.rs:505-532`). If the move leaves a marker in version 1's `state`
(for example `.moved-to-v2` listing the info hashes), version 1 can show
where the episode went and offer to open version 2 instead.

**Evidence.** v2-beta-release.md, "Torrents".

**Gain.** No second download of something the viewer already has, on both
systems. Version 1 is correct without it.

**Risk.** It ties version 1 to a file version 2 writes; the marker's
format becomes a contract between the two. New strings in all three
languages.

**Check before porting.** The marker's format agreed with version 2's
onboarding; what happens when version 2 is uninstalled after the move;
the strings.

## 8. Watch together: a guest's own copy replaces the room's film

**What.** With a local file as the room's film, a guest who may drive and
opens their own copy with another hash (a different rip) publishes it as the
room's film, at that guest's position; a guest opening any file over a film
hidden by its owner does the same. Version 2's fix: `localOpen`, `restated`
and `durationKnown` in `src-skathi/app/src/lib/sync/` (2026-12-01).

**Evidence.** Reproduced on version 2 before its fix, against a local relay;
in version 1 read from the same code (`src/lib/sync/apply.svelte.ts`,
`shareWhatIsPlaying`), not run.

**Gain.** A room of local files with different rips works for guests who may
drive. **Check before porting.** Whether version 1 publishes a length of 0 at
`file-loaded` as version 2 did (not run); the way to change the film on
purpose, which for a guest starts after a copy was open.

## 9. Casting: the ends version 2 ties up

**What.** Found while porting casting to version 2 (2026-12-01), each fixed
there and present in version 1's code:

- `cast_forget_prepared` compares the path with `starts_with` before
  resolving it, so a path with `..` passes the check (from source,
  `src-tauri/src/cast/mod.rs`). Version 2 resolves it first.
- A stopped LAN server leaves its open connections up, answering 404 until
  the receiver closes them (from source; version 2 drops them).
- A load that races a disconnect can leave the server running (from source).
- A second prepare does not end the first; two ffmpeg jobs run (from source).
- AirPlay's disconnect leaves the LAN server up with its token (from source).
- Quitting with a live session does not tell the receiver to stop, and leaves
  ffmpeg running (from source).
- A subtitle's file extension goes into the URL and a header unchecked (from
  source).
- Windows: the session drops its socket with the receiver's answer unread, so
  Windows resets it and the goodbyes after the first are lost. Version 2 shuts
  its side and reads until the receiver hangs up (measured in version 2 against
  a loopback receiver; version 1 has the same code, not run).
- Windows: ffmpeg outlives a player that is killed (version 2 puts every
  ffmpeg in a kill-on-close job object; measured there, version 1 from source).

**Evidence.** Version 2's `src-skathi/KNOWN-ISSUES.md` entry 15 ("Not version
1's") and `.claude/rules/casting.md` ("Two generations"); the loopback fake
receivers in `src-skathi/src/cast/fake.rs` and `dlna/fake.rs`.

**Gain.** No file outside the cast cache can be removed through the forget
call; no server or ffmpeg left behind; a television that stops when told.

**Check before porting.** The same fake receivers, ported to version 1's
tests; quitting mid-cast and mid-prepare on both systems.

## 10. Notices: the Windows FFmpeg is LGPL-3.0-or-later

**What.** Version 1's manifest (`licenses/manifest.json`) calls FFmpeg
LGPL-2.1-or-later "built with `--disable-version3`". That is true of the
macOS build; the Windows DLLs come from BtbN's `lgpl-shared` build, which is
configured with `--enable-version3` (measured from the shipped `ffmpeg.exe`'s
configuration in version 2's payload; same SDK in version 1), so they are
LGPL-3.0-or-later. Version 2's notices were corrected (a separate entry with
the LGPL-3.0 and GPL-3.0 texts).

**Also.** The builder links several dozen libraries statically into those
DLLs, and neither version's notices lists them. The download is the
unpinned `latest` build, so the exact set has to be read from the shipped
files (`ffmpeg -buildconf`).

**Check before porting.** Pin the SDK build; list what is linked into it;
regenerate the notices.

## 11. Torrents: do not release a torrent between two of its files

**What.** The `filename === null` branch of the property handler
(`src/lib/bridge.svelte.ts:163` in version 1) releases the torrent at once.
But `filename` is also null for the moment between one file's end and the
next one's start, and `openTorrent` sets `torrent.info` *before* the
`loadfile` that replaces whatever is playing. So the torrent just added is
released under its own file: the swarm is paused, `torrent.info` is
cleared, and mpv opens a stalled stream with no buffer map and no
readout. Version 2 now waits 300 ms (the start screen's own wait, which
releases it anyway) and skips the release when what plays by then is a
file of the same torrent (`releaseUnlessReplaced`).

**Evidence.** Measured in version 2 on macOS: a magnet opened over
onboarding's demo released the torrent within a second of the `loadfile`
(a stack logged from `releaseTorrent`), and the page lost the torrent's
state for the whole run. With the deferred release it played from 0:00,
3.2 s from `loadfile` to playback. Inferred for version 1, whose handler is
the same: a magnet opened over a playing file, or the next episode of a
season, should hit it. Not checked in version 1.

**Gain.** A torrent that opens over another file keeps its buffer map,
its download readout and its piece priority from the first second, on both
systems.

**Risk.** Low: a torrent is kept 300 ms longer after its film closes.

**Check before porting.** In version 1, open a magnet while a local file
plays and watch whether `torrent_release` is called; open the next episode
of a season from the queue.

## 12. The title scrim: one curve instead of five stops

**Version 2.** `TopBar.svelte` `.topscrim` (branch `v2-hdr-readability`).

**What it is.** The gradient under the title bar was five stops, and each change
of slope read as an edge: a dark band ending and a fading shadow beginning
(reported by the owner on both versions). Version 2 draws one S-curve in 16
steps, held for the first 8 % of the height, with the same density at the
window's edge (0.66) and at the title's line (0.57).

**Gain.** A scrim with no visible band. The denser HDR variant is version 2's
alone: version 1 tone-maps HDR to SDR by default.

**Risk.** Low: a style. WebView2 and WKWebView both paint multi-stop gradients.

**Check before porting.** The title over a white picture still reads (4.5:1
with its shadow) on both systems.

## 13. Casting: the queue onto the device's other transport

**What.** A television can have both a Google Cast and a DLNA face, and the
ladder picks one per file (`transportFor`). When the queue moves a live
session to the next file, `castCurrentFile` runs with `keepSession` and skips
the connect on both paths (`if (!keep)` in the Cast half and in
`castOverDlna`, `src/lib/cast/session.ts` in version 1), whichever transport
the session is on. So a session that played over DLNA and reaches a file the
ladder sends over Cast sends a `cast_load` over a Cast connection nobody
opened, while the renderer keeps the previous file; and the mirror, a Cast
session reaching a file only DLNA takes, sends a `dlna_load` to a renderer
that was never connected. Version 2 lets the old connection go first
(`leaveTransport`: the poll stops, the old transport is disconnected), then
connects the new one, keeps what the end of the session resumes to as read
when it began, and ends the session with its reason when that connect fails.

**Evidence.** Version 2: reproduced in a test against a mocked host,
`src-skathi/app/src/lib/cast/session.test.ts`, "the queue onto the other
transport of the same device" — the DLNA-to-Cast and Cast-to-DLNA cases and
the failed connect fail before the fix and pass after it; a DLNA-only
renderer still keeps the next file on its one connection. Not run against a
television in either version. Version 1: from source — its `castCurrentFile`
and `castOverDlna` have the same `if (!keep)` around the connect, and
`castFollow` calls with `keepSession: true` whatever the transport. Not
checked in version 1.

**Gain.** A season that mixes containers (an MP4 episode in an MKV season)
keeps playing on a television with both faces instead of stopping on the
episode that changes transport.

**Risk.** Low: only a queue advance whose transport differs from the
session's takes the new path; the receiver of the old transport shows its
idle screen for a moment before the new one starts.

**Check before porting.** On a television with both faces, queue an
episode DLNA takes and one it does not (or pin nothing and use two
containers); advance and watch which connect is made. Version 1's DLNA
refusal fallback (`fallbackToCast`) already disconnects first and is the
model.

## 14. Casting: what reaches the television belongs to the load that sends it

**What.** Version 2 binds everything a load sends to the load: the title is
read with the path a start admitted, before its first wait, and kept on the
session for every reload inside it; every start and track switch compares an
attempt number after every wait; and the host numbers its loads (Cast and
DLNA) so that an older one sends nothing after a newer one, DLNA's loads run
one at a time, and a DLNA disconnect supersedes a load still retrying `Play`.
See the version 2 bullet "the television is told the title of what it plays"
in [rules/casting](rules/casting.md). Version 1 has none of this. Its paths
that could send something of a private source are reported to the owner
separately and are not listed here; the rest, **from source**:

- **No ordering between loads.** Two `castCurrentFile` calls can overlap (the
  end screen's countdown during a prepare, two device clicks during a
  connect, the DLNA fallback from a poll); each one's `cast_load`,
  `dlna_load`, `airplay_open`/`airplay_replace` lands when its own prepare
  ends, so an older file can replace a newer one on the television, under its
  own title. After `endCast` and a fresh start, a prepare that was not
  canceled passes the `cast.active` check and loads onto the new session.
  On the host, `Cmd::Load` and `SetAVTransportURI` go out in call order, and
  DLNA's `attach_subtitle` attaches to whichever registration is current, so
  an older load still converting its subtitle can put its caption on the
  newer registration.
- **The wrong title, a public one.** The same late reads as version 2 had
  (`player.displayTitle` after a prepare, a connect or a torrent's lead) send
  another public file's title with the cast file's stream when the player
  moved during the wait — the queue, an end-screen card (`playEntry` straight
  from `EndScreen.svelte`, which bypasses the guard that ends a cast when a
  file is opened), or a skip already on its way.
- **`advancing` holes.** `dlnaSwitchSub` sets `session.advancing` for a whole
  DLNA load, so a file opened meanwhile does not end the session, and its
  `finally` clears the flag of a `castFollow` in flight. `castFollow` keeps it
  set through the whole prepare of the next file (up to half a minute), with
  the same effect. `poll()` checks `advancing` before its await but not after,
  so an `ended`/`stopped` that comes back mid-follow can advance twice or fall
  back to Cast.
- **Track switches during a follow** read the player at call time while
  `castSrcPath` still names the previous file: the audio switch, the DLNA
  subtitle reload and the AirPlay rendition rebuild take the next file's
  title or tracks.
- **Container tags in a prepared copy.** The prepare commands do not drop the
  source's metadata (no `-map_metadata -1`), so an embedded title tag goes
  into the served copy. Direct play and DLNA send the original file anyway;
  whether a receiver shows the tag is **not checked**.

**Gain.** The television shows the title of what it plays, and a stop or a
newer start is never overtaken by an older load.

**Risk.** The DLNA one-load-at-a-time lock makes a newer load (or a
disconnect) wait for the command an older one has on the wire, up to one
SOAP timeout.

**Check before porting.** While casting to a Cast device and to a DLNA
television, switch videos several times quickly (next, previous, another
file, the queue advancing by itself) and check that the television's title
always matches what it plays; disconnect while a slow television is still
starting and check it does not start again.

## 15. Watch together: a failed file of one's own is a failure, not a wait

**What.** In a room with a film, a member who opens a file of their own that
mpv cannot open is left on the start screen with nothing, and the readiness
says "opening" (`ready.ts`: no file, the room has content, nothing of the
room's failed), so the room freezes for the 45 s grace and then names the
member late — their own row reads "Waiting for you". `syncNoteLoadFailed` only
judges the room's own load (`roomLoad`). Version 2's fix (2026-12-08):
`ownFailed` in `readinessOf` (ready, reason `failed`), set by
`syncNoteLoadFailed` for a path that is not the room's source — at once for a
file on disk, after the grace for a link — and a callback the page runs after
`reportLoadFailure` has said "could not open", which reopens the room's film
(`backToRoom`) for the reconciler to bring to the room's position. And
`positionAt` stops at the content's `duration` when it is known: a room left
playing while nobody was on its film ran past its end (seen paused at 121.1 of
a 120 s film).

**Evidence.** Seen on screen in version 2 before its fix; in version 1 read
from the same code (`src/lib/sync/ready.ts`, `apply.svelte.ts`,
`bridge.svelte.ts`'s `loadFailed`, `protocol.ts`'s `positionAt`), not run.

**Gain.** A broken file in a room costs its member a message and a moment,
and nobody a 45-second freeze.

**Check before porting.** Version 1 has no "watching something else"
(`wire.elsewhere`) and no `backToRoom`: the way back is reopening the room's
film as on joining (a local film only from a copy open earlier). Check that a
file mpv skips in a folder queue (the next entry loads) does not trigger the
way back.

## 16. Frame stepping: the keyframe probe finds the previous group

**What.** `frame_step_probe` asks for the group before the current one with a
seek a millisecond before the current keyframe. An MP4 seeks by decoding time,
which runs ahead of the presentation time wherever there are B-frames (a
keyframe shown at 10.000 is decoded at 9.967), so that seek lands on the
current keyframe, `group_at` answers "seek landed after the position" and
`prev` is always `None`. Version 2's copy (`src-skathi/src/frame_step.rs`,
2026-12-09) seeks again from 1, 5 and 30 s further back when that happens.

**Evidence.** Measured in version 2's probe test on synthetic 1080p60 H.264
and HEVC files with ten-second groups and B-frames: `prev` was `None` at every
position before the fix and the right keyframe after it. Version 1's
`src-tauri/src/frame_step.rs` has the same `group_at`, not run.

**Gain.** The memory estimate for backward decoding sees the group behind the
position. Without it, in the last group of a file (no next keyframe) `longest`
is only the distance from the keyframe to the position, which undercounts the
group mpv starts decoding next; the landing check then ends backward decoding
for the file after a bad step, instead of it never being entered.

**Check before porting.** The smoke test (`FP_TEST_VIDEO=… cargo test
frame_step_probe_smoke`) with a file that has B-frames; its new assertion
fails on the old code.

**Also in version 2's copy (from review).** A scan cut short by its packet or
time limit, or a failed scan for the previous group, is an error rather than
an answer without that keyframe; every packet of every stream counts toward
the cap. And a torrent still downloading is not probed at all — version 1
probes it once the 20 s behind the position has arrived, but the demuxer reads
ahead of every packet and seeks where the index says, so nothing keeps it out
of a hole, which reads back as zeros. Such a torrent steps natively until it is
complete. Version 1 would trade backward decoding mid-download for that.

## 17. Torrents: a selection recorded on the entry it was made for

`select` in `src-tauri/src/torrent/add.rs` takes the entry's handle, waits for
it, then records the file in the entry it looks up again by hash. A session
rebuilt during the wait (a preference change) leaves a new entry under that
hash, which is then marked as having the file selected on a handle that never
had it, so a later request skips selecting it there. Version 2 checks that the
entry still holds the handle it waited on (`Arc::ptr_eq`) and answers 503
otherwise.

## 18. yt-dlp: no console window on Windows, and no `PATH` written at run time

`ytdlp_install` and `ytdlp_update` in `src-tauri/src/lib.rs` run yt-dlp
(`--version`, `-U`) with a plain `std::process::Command`. On Windows the player
is a GUI-subsystem process and yt-dlp a console program, so each run opens a
console window of its own for as long as it lasts (**inferred** from how
Windows starts a console program from a GUI one, not seen in version 1).
Version 2's copy (`src-skathi/src/ytdlp.rs`) passes `CREATE_NO_WINDOW`, as its
cast `prepare` does for ffmpeg. **Not checked** on Windows in either version.

`ytdlp_path` also prepends yt-dlp's folder to `PATH` with `std::env::set_var`
while the process runs, which is racy against libmpv and the webview reading
the environment from their own threads (**from source**). Version 2 leaves
`PATH` alone and relies on the absolute path in `ytdl_hook-ytdl_path`, which
version 1's own comment says the hook runs (measured there).

**Check before porting.** On Windows, an install and an update from the link
box with no window flashing; a YouTube link playing afterwards with `PATH`
untouched, on both systems.

## 19. Subtitle search: what review of version 2's copy found in version 1's code

Each **from source**, in `src-tauri/src/opensubtitles.rs` and the page's
`subs.svelte.ts` / `history.svelte.ts`, fixed in version 2's copy:

- The panel's automatic search for a file under an excluded folder still sends
  the prefilled title (the hash is withheld, the title is not).
- `SESSION_LOADED` is set before the keychain read finishes, so a download at
  that moment goes out without the token; a renewal in flight can write a token
  back after a sign-out; a 401 on an old token can clear a newer session.
- `subs_logout` ignores a failed deletion and says "signed out";
  `remembered_password` reports the request, not what the keychain took.
- `writable` probes with a fixed file name that would truncate a file of that
  name; `free_name` hands back an occupied name after `(99)`, and the write
  that follows is not exclusive.
- Removing a downloaded subtitle deletes whatever is at the recorded path,
  including a corrected copy the viewer saved over it.
- yt-dlp's first download is not checked against `SHA2-256SUMS`, and is written
  over the existing copy before it is known to run.
- The provider's language field goes into the file name unfiltered (`../`
  included), and the remote name's extension is kept whatever it is.
- Requests are not held to HTTPS: a VIP `base_url` given as `http://` gets the
  token over HTTP, and the download link's scheme is not checked.
- The remembered password is not tied to its account: a sign-in with "remember"
  off ignores a failed deletion, and a renewal can send an earlier account's
  password with the current name.
- A search, a download or an account refresh that answers after the dialog was
  reopened for another file, or after a sign-out, lands in the new state; the
  automatic search checks the privacy of whatever file is open by then; a failed
  sign-out is only logged.
- A managed yt-dlp that no longer runs can only be "updated" by running it.
- A download's retry after a 401 takes whatever session is current, so a
  sign-in to another account meanwhile pays for it.
- A hash search answers `match_kind: hash` for any non-empty answer, flagged
  `moviehash_match` or not.

**Check before porting.** Version 2's tests for each (`opensubtitles.rs`,
`ytdlp.rs`, `history.test.ts`) carried over.

## 20. The announcement feed: what review of version 2's copy found in version 1's code

Version 2's `src-skathi/src/announce.rs` and `announce.svelte.ts` began as version 1's files, and the
review of PR #218 found these in both; version 2 has them fixed, version 1 does not (**from source**).

- **A download is bounded only by its `Content-Length`.** `bytes()` collects the whole body, so a
  response without the header (feed, signature or media) can grow without limit before the size
  check. Version 2 reads chunk by chunk and stops at the limit (`read_capped`).
- **Media redirects are followed.** The allow-list is checked on the address asked; reqwest's default
  policy then follows a hop to any host. Version 2 follows none, for the feed and the media.
- **The serial floor is not known to be on disk before a feed is drawn.** `save_state` ignores a
  failed write or rename, and two reads can compare against the same old floor. Version 2 saves the
  floor first, draws nothing when it was not kept, and holds a lock around read-compare-write.
- **A withdrawal leaves the start screen's badge, an open notification and an open post behind.**
  After a 404, a refusal or a feed without the entry, the frozen snapshot still opens the withdrawn
  post and its actions still act. Version 2 drops withdrawn entries from every surface and refuses
  actions on them, while still not changing a badge for a fresher copy of the same entry.
- **A signed paragraph of a long run of spaces takes seconds to parse** (the newline regex rescans the
  run from every position), and the text is parsed before its length is checked. Version 2 trims each
  line once and refuses a source over four characters per unit of the limit before parsing.
- **The cached read before the window has no deadline.** Version 2 gives it 1.5 s.
- **English is parsed before its length is checked** — the source cap above covered only the
  translations. Version 2 refuses an over-long English source the same way, before parsing.
- **An escaped `\*\*` closes bold.** The inline parser looks for the next `**` without skipping a
  backslash; version 2's search is escape-aware.
- **A date that does not exist passes** (`2026-02-31`): the parser checks each field's range, not the
  day against the month. Version 2 checks it, leap years included.
- **An oversized signature beside a good feed is read as a missing pair**, so the old cache stays
  drawn instead of the refusal. Version 2 treats "too large" on either half as a refused pair.
- **A slow refresh can finish after a newer one and undo it** (a withdrawal comes back). Version 2
  numbers each refresh before the network and drops an answer older than the last one applied.
- **The media host check is a string prefix test**, which a user-info part or a port slips past.
  Version 2 parses the address and compares the host, the scheme and the port.
- **Two processes share the floor without a lock.** Version 2 takes a file lock around
  read-compare-write and syncs the state file before renaming it.
- **A post acts on its actions by the entry's id**, so a correction under the same id that removed a
  link still lets the copy on screen open it. Version 2 redraws open surfaces from the live entry and
  acts only on an action that entry still has.
- **The media command fetches any path on an allowed host**, with the digest optional. Version 2
  requires the digest and fetches only an address and digest the verified feed on disk names together.

**Check before porting.** Version 2's tests (`announce.rs` `a_body_without_length_stops_at_the_limit`,
`a_redirect_is_not_followed`; `announce.test.ts`) carried over; version 1's own `postVideo` playback
path does not have version 2's history mark and needs none.

## 21. Sound output: the Windows default device under mpv's id

`src-tauri/src/audio_output.rs` reports the default endpoint by `IMMDevice::GetId`, which reads
`{0.0.0.00000000}.{GUID}`; mpv's device list drops the `{0.0.0.00000000}.` part, and the page keys a
device's latency offset by mpv's form. The same speaker therefore has two keys, one when playback is
left on the default device and one when it is picked by name, and switching between the two loses the
saved offset. Version 2 strips the prefix before reporting (`audio_output.rs` `mpv_id`, with the test
`endpoint_ids_take_mpvs_form`). The page moves an offset kept under the long key (version 1's own, or one an import brought) to the short one when it reads the store (`audio-output.svelte.ts` `mpvIds`); a port to version 1 needs the same, or its viewers lose the offsets they saved.

## 22. Torrents: `MAGNET:` in capitals

`isTorrentLink` accepts the scheme in any case, but `src-tauri/src/torrent/add.rs` tests
`starts_with("magnet:")` before reading a local file, so `MAGNET:?xt=…` is read as a path and fails
at `std::fs::read`; librqbit itself dispatches only on a lowercase `magnet:`. Version 2 lowercases the
scheme right after trimming the source and leaves the rest of the link as it came (`add_inner`).

## 23. Casting: what review of version 2's copy found in version 1's code

The full review of version 2's casting (PR #285) and the follow-ups stacked on it fixed these in
version 2's `src-skathi/src/{cast,dlna}/`, `airplay*.rs` and `app/src/lib/cast/`. Version 1's
`src-tauri/src/{cast,dlna}/`, `airplay*.rs` and `src/lib/cast*` began as the same code. Each line
gives the version 2 commit, the bug, and what version 1 has: **from source** where version 1's code
on `main` was read for it, **not checked** where it was not. Version 2's tests for each (`cast/tests.rs`,
`dlna/tests.rs`, `airplay.rs`, the page's `cast/*.test.ts`) are the place to start a port from.

**Google Cast**

- **The device check could wait forever on a stalled frame** (`89a621ab`). The six-second deadline covered a frame's length, not its body. Version 1: the same code in `cast/castv2.rs` (from source).
- **The device check waited out its deadline after the receiver closed** (`78f70e51`). A close before a frame's first byte was not a result, so each such address in a sweep cost six seconds. Version 1: the same code (from source).
- **A status of the displaced media cleared a pending LOAD** (`5619a716`). The LOAD's own failure that followed then matched nothing, and the page went on showing playback. Version 1: the same shape — any status that is not IDLE clears `load_request` (from source).
- **A LOAD nobody answers waits forever** (`dcfc7581`, a follow-up to #285). The heartbeat keeps the connection alive, so a receiver that takes the LOAD and says nothing leaves the session loading. Version 1: the same, `castv2.rs` has no deadline on `load_request` (from source).
- **A range with a capitalized unit got the whole file** (`6d3ef874`). `Range: Bytes=0-1` was not understood. Version 1: the same, `parse_range` in `torrent/http.rs` strips only `bytes=` and the casting server uses it for files too (from source).
- **A private file with no extension put its name in the URL** (`39cf7d0d`). The "extension" of a name without a dot was the whole name. Version 1: the same in `cast/mod.rs` and `cast/server.rs` (from source).
- **A torrent was served with another type than the renderer was told** (`3311974b`). Version 1: the same, the torrent branch of `cast/server.rs` keeps the torrent server's guess (from source).
- **A request for the previous file counted as a fetch of the new one** (`4136b5c6`). The peers and the remote count were recorded before the token was read. Version 1: the same in `cast/server.rs` (from source).
- **Anything answering on port 8008 could redirect the sweep's name request** (`581fee59`). It went through the DLNA client, which follows redirects. Version 1: the same in `cast/discovery.rs` (from source).
- **Any TLS service on port 8009 was listed as a television** (`9a04809f`). Version 1: the same (from source).
- **Swept receivers appeared late and left after one missed answer** (`57907e43`). Version 1: the same in `cast/discovery.rs` (from source).
- **A film without sound could not be prepared** (`0f80a7bf`). The first audio track was mapped as required. Version 1: the same (from source).
- **Two runs of one track copy shared a partial file** (`b4e68bac`), **and the cache's prune deleted a running prepare's partial file** (`7e737575`). Version 1: `cast_prepare` already names each run's partial file, `cast_prepare_tracks` does not; the prune is the same (from source).
- **A cancel too early or too late did not stop a prepare** (`976893ea`, with `fe2e2a83`). A copy was still written after the session ended, a private file's included. Version 1: the same shape, the cancel only kills a parked child (from source).
- **An HLS load served, and later deleted, any folder** (`8c270210`). Version 1: the same, `cast_load` serves `file.parent()` for any HLS load (from source).
- **Overlapping loads undid each other** (`8adb9f35`, `cb9212c7`, `1c41e0fb`, `53d5a115`, `cc3f1dd5`, `18a8676a`). An older load could stop a newer one's listener or send its LOAD last; a disconnect did not stop loads on their way. Version 1: no load numbering at all (from source; see item 14). Whether version 1 needs the whole design is open.

**DLNA**

- **A renderer's URLs were fetched wherever they pointed** (`5655a3f4`, a follow-up to #285). An SSDP answer's LOCATION, the description's control URLs and redirects reached loopback, link-local and public addresses. Version 1: the same, `dlna/description.rs` fetches the LOCATION as given and `control.rs`'s client follows redirects (from source).
- **A renderer's error and state were misread, and one film's state carried into the next** (`87e345b0`, with `754d5d21`). PLAYING beside ERROR_OCCURRED counted as playback; a refused paused seek was held; the next film inherited the hold and the length. Version 1: the same (from source).
- **A poll during a load was applied to the new film** (`da6043c3`, `ec16ee20`). Version 1: similar, the poll does not skip `loading` (from source).
- **A stop at the very end did not advance the queue** (`8e83f8ab`, `3656aa3a`, replacing `a67189f8`). Judged by the previous poll's position, and never the end with an unknown length. Version 1: the same (from source).
- **The mute always read "not muted"** (`e24f328b`, with `e7b35564` and `ebe34dd9`). Version 1: the same, `dlna_status` returns `muted: false` (from source).
- **A disconnect during a load left the LAN server running** (`d5d9562b`). Version 1: similar, no load turn (from source).
- **The last renderer never left the picker** (`8eb7487c`). Version 1: the same (from source).
- **A cut-off SOAP answer counted as success**, and a refused `GetProtocolInfo` listed formats (`fb1582ae`). Version 1: the same (from source).
- **A description's services borrowed each other's URLs** (`f43dce87`). Version 1: the same in `dlna/description.rs` (from source).
- **A duration of 59.9996 s was written `0:00:60.000`** (`fb9cc4b3`). Version 1: the same (from source).
- **A subtitle could be attached to the next film** (`df6699a4`). Version 1: the same, `attach_caption` takes whatever registration is current (from source).
- **A viewer's own subtitle in a folder named `.subs` was deleted at the disconnect** (`fa0b7e8f`; `dfeb3a68` on the review branch). **Fixed in version 1 by #286.**
- **A stale DLNA load deleted the converted subtitle a newer load serves** (a follow-up to #285, `v2 DLNA: a stale load leaves the newer load's converted subtitle`). The fix above emptied the copies' folder without a guard when a load sent no converted copy, and before each conversion; and a load refused because its registration was replaced deleted its copy, which is the newer load's own file when both sent the same subtitle. Version 1: the same race in its copy of that fix; fixed there by #286 (`clear_unregistered_captions`), which version 2 now ports, with the refused copy kept when the current registration serves it.

**AirPlay**

- **A seek to the last second read as the end** (`18b6c22c`, with `6f6eaa74`). Version 1: the same shape in `airplay.rs` (from source).
- **One session's open or replace acted on the next** (`fd55daa6`, `c7dcf71a`, `910c92f7`). Version 1: similar, no turn and no disconnect count (from source).
- **A line break in a track's name broke the HLS master** (`ef67fb1a`). Version 1: the same in `airplay_hls.rs` (from source).

**The page and the cache**

- **A private file's prepared copy could outlive its session** (`1d2e8662`, a follow-up to #285). The delete was best-effort, and nothing on disk marked a copy private. Version 1: the same, `cast_forget_prepared` ignores a failed `remove_file` and there is no mark or sweep at start (from source).
- **Late results from an earlier search or check showed up** (`7628eff9`, less the conversion dialog). Version 1: similar in `cast-diagnosis.svelte.ts` and `cast/discovery.ts` (from source; the menu's part not checked).
- **A set listing `VIDEO/MP4` was not a television, and a file named with `#` or `?` lost its extension** (`9f80cba4`). Version 1: the same in `cast/devices.ts` (from source).
- **A start, a queue move or a track pick answered for another** (`cceb7d3e`, `81cb03e2`, with `0951da2d` and `f04d71aa`). Version 1: partly similar (from source for some lines; each case not checked).
- **A superseded torrent start disconnected the newer one's transport** (`1fbff804`), **a refused queue move left the television and the player on different files** (`aef278fb`), **repeat-all on one file ended the session** (`f880d8af`), **an AirPlay rendition nobody took stayed in the cache** (`0afea850`). Version 1: not checked.

**Version 2 only.** The picture conversion (`f2596fdb`, `8c2ce49f`, `484e9a62`, `45cd3b9e`, `9b71e87a`, `2252ad2c`, `d4440e36`, `c0626bc7`, `3dc58543`), the host layer's job numbers (`88db4ec7`), a first load overtaken by a track pick (`704c86c1`, which answers the host's `superseded`), the AirPlay picker's clock (`6088a8cd`; version 1 already uses `Instant`), tests only (`ea61b429`, `855e1338`, `747a6e12`), the changeset (`c76fd0e6`). The one-transport rule written down with the follow-ups (`aba68e94`) holds for version 1's shared server as well, and is a description, not a fix.

**Check before porting.** Version 2's tests carried over, against version 1's fake receivers where it has them; then a session per transport on a real television, including a disconnect while a slow television is still starting.

## 24. Seeking: what a file costs is timed to the wrong moment

**What.** `noteSeekCost` in `seek.svelte.ts` stops its clock when `command('seek', …)` resolves, which is when mpv accepts
the seek, not when the frame is there. So no file is ever found slow, and a drag over a file with rare keyframes asks for
exact frames that do not come in time. Version 2's answer is `seek-cost.ts` (ROADMAP-v2 V2-41): the seek is timed to
`playback-restart`, and a fast drag shows keyframes on any file.

**Evidence.** Measured with mpv 0.42 and in version 2 (the table in V2-41). Version 1: the same lines (**from source**); its
pump also frees itself on the command's return, so the numbers there will differ (**not checked**).

**Check before porting.** `kdrag` is version 2's driver; version 1 needs a drag by hand over a file with a keyframe every 10 s
or more. Arrows on such a file become keyframe jumps, as its rule has always said.
