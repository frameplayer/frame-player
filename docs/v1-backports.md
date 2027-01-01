# Version 1 backports

What was found or fixed while building version 2 and is still missing in version 1. **A list, not a plan**: nothing
here is scheduled. Both versions are on `main`, so a backport is an ordinary pull request with a changeset in
`.changeset/`. The evidence, risks and commit hashes were here in full until commit `e94526e3`
(`git show e94526e3:docs/v1-backports.md`). The numbers are quoted elsewhere and stay; 5 and 8 are ported.

Read each one again in version 1's code before porting it. **Unless an item says otherwise it was read in version 1's
source and not reproduced there**, and the measurements are version 2's. Where version 2 has tests, port them first.

## Playback and the picture

### 1. A lighter mpv render set

**What.** Defaults under the viewer's `mpv.conf`: `profile=fast`'s keys, `dither=fruit`, `linear-downscaling=yes`,
`correct-downscaling=yes`, `hwdec-threads=1` (item 3).

**Where.** Where version 1 gives mpv its options, skipping every key `isUserConfKey` reports, as
`src/lib/picture-adjust.svelte.ts` does. Send the keys one by one, never `profile=fast` itself, and apart from the
viewer's lines: one refused line drops all of those.

**Gain, measured in version 1** (24 fps, screen-sized, no drops):

| | 1080p | 2160p PQ / HDR10 | GPU time |
|---|---|---|---|
| macOS 1.48.1, memory | −86 MiB (655 → 569) | −327 MiB (1399 → 1072) | 9.3 → 3.3 %, 13.7 → 6.0 % |
| Windows 1.49.1, private bytes | −99 MiB | −194 MiB | 2.30 → 1.85 %, 6.54 → 5.67 % |
| Windows 1.49.1, GPU memory | −66 MiB | −219 MiB | |

**Check.** Keep `dscale` at hermite: bilinear leaves ghost rings in the mini player on Windows (SSIM 0.862 against
0.934). Keep `correct-downscaling`, or the mini player is moiré. Decide on peak detection: the Windows numbers are
without it. Read every key back on both systems, and look at real content, seeks, frame steps and the upscaler.
Upscaling gets softer (0.997 → 0.945 on a zone plate). More in [native-frames.md](native-frames.md), "A lighter
render set in the port".

### 2. `swapchain-depth=1` on Windows

**What.** One option for the swap chain mpv owns under `--wid`. **Gain, measured in version 1** on top of item 1:
−31 MiB of GPU memory at 1080p, −32 with HDR10. **Check.** Alone over the defaults, at 60 fps, on a slower GPU and on
AMD or Intel: there is one buffer less in flight. macOS was not measured.

### 3. `hwdec-threads=1`

**What.** One decoding thread instead of four. **Gain.** 96 MiB of GPU memory with 4K HDR on Windows, 114–121 MiB on
macOS. **Cost.** 4K HEVC decodes at 450 frames a second instead of 512 on a fast GPU. **Check.** An older or
integrated GPU, 8K and 4K at 60 fps, seek and step-back latency.

### 4. The upscaler's memory after it is turned off

**What.** In version 2, 383 of the upscaler's 419 MiB stayed after it was turned off (Windows), and 500–630 MiB on
macOS. **First check whether version 1 has it at all**, since it renders through its own swap chain. If it does, make
the video output again when the upscaler goes off, and look for a black frame while that happens.

### 12. The title scrim's edge

**What.** Version 1's scrim (`src/lib/components/TopBar.svelte`, `.topbar::before`) is one straight ramp to transparent
over 76px, whose end can read as an edge. Version 2 draws an S-curve in 16 steps (`.topscrim` in its `TopBar.svelte`).
Take the SDR curve only. **Check.** The title over a white picture still reads at 4.5:1.

### 16. Frame stepping: the previous group is never found in a file with B-frames

**What.** `src-tauri/src/frame_step.rs` looks for the group before with one seek to 1 ms before the current keyframe.
An MP4 seeks by decoding time, so that lands on the current keyframe again and `prev` is always `None`: the memory
estimate for backward decoding misses a group. Version 2's `frame_step.rs` seeks again from 1, 5 and 30 s further back.

**Also there.** A scan cut short by its limit is an error and not an answer; every stream's packets count toward the
limit; a torrent still downloading is not probed at all.

**Check.** `FP_TEST_VIDEO=… cargo test frame_step_probe_smoke` with a file that has B-frames; version 2's assertion
fails on the old code.

### 21. The default sound output has two ids on Windows

**What.** `src-tauri/src/audio_output.rs` reports `IMMDevice::GetId` as it is, with the `{0.0.0.00000000}.` prefix that
mpv's device list drops. One speaker so has two keys, and its saved latency offset is lost between "default" and
"chosen by name". **Port.** `mpv_id` (test `endpoint_ids_take_mpvs_form`) and the page's `mpvIds`, which moves offsets
already saved under the long key.

### 24. A seek's cost is timed to the wrong moment

**What.** `noteSeekCost` in `src/lib/seek.svelte.ts` stops its clock when `command('seek')` returns, which is when mpv
accepts the seek. No file is ever found slow, and a drag over rare keyframes asks for exact frames that come too late.
**Port.** Version 2's `lib/seek-cost.ts`: timed to `playback-restart`, with keyframes while the drag is fast
([ROADMAP-v2.md](ROADMAP-v2.md), V2-41). **Check.** A drag by hand over a file with a keyframe every 10 s.

### 25. A path with a letter across its seventh byte panics

**What.** `normalize_path` in `src-tauri/src/thumb_service.rs` slices `p[..7]` to look for `file://`, which panics when that
byte is inside a letter: `E:\电影\a.mkv`, once there is an excluded folder to compare with. Found by reading, not run.
**Port.** `get(..7)`, as `file_url_path` in version 2's `thumbs.rs`, with its test
`a_name_that_cannot_be_decoded_or_cut_at_a_byte_is_still_compared`.

### 26. An audio track chosen while stepping back

`restoreTrack` in `src/lib/frame-step.svelte.ts` writes the track from before the session at the next play or seek, over
one chosen meanwhile. **Port** `frameStepBeforeAudio` and its callers in `tracks.svelte.ts`, with its test.

## Torrents

### 6. The prune leaves the torrent's metadata copy

**What.** `prune_orphaned_store` (`src-tauri/src/torrent/session.rs`) removes `<hash>.torrent` and `<hash>.bitv` but not
`.meta/<hash>.torrent`. Remove it too. **Check.** That nothing reads it after a prune (the remembered list, the
"continue watching" card).

### 7. A torrent moved to version 2 is downloaded again

**What.** A "continue watching" card whose folder is gone adds the torrent again from its magnet. Matters only once
version 2 moves torrents, which is not built ([v2-beta-release.md](v2-beta-release.md), "Torrents"). Then a marker in
version 1's state could say where the film went. The marker's format would be a contract between the two.

### 11. A torrent is released between two of its files

**What.** `src/lib/bridge.svelte.ts` releases the torrent as soon as `filename` is null, which it also is for a moment
between one file and the next. A torrent opened over a playing file loses its buffer map, readout and piece priority.
Seen in version 2, not tried in version 1. **Port.** Wait 300 ms and skip the release when a file of the same torrent
plays by then (`releaseUnlessReplaced`). **Check.** A magnet opened over a local file; the next episode from the queue.

### 17. A selection is recorded on another session's entry

**What.** `select` in `src-tauri/src/torrent/add.rs` waits for a handle and then looks the entry up again by hash. A
session made again meanwhile gets the file marked as selected on a handle that never had it. **Port.** Version 2's
check that the entry still holds the same handle (`Arc::ptr_eq`), and 503 otherwise.

### 22. `MAGNET:` in capitals

**What.** `isTorrentLink` takes any case, `src-tauri/src/torrent/add.rs` tests `starts_with("magnet:")`, so the link is
read as a file's path. **Port.** Lowercase the scheme right after trimming (`add_inner`).

## Casting

### 9. What casting leaves behind

- `cast_forget_prepared` (`src-tauri/src/cast/mod.rs`) tests `starts_with` before resolving the path, so one with `..`
  passes. Resolve first.
- A stopped LAN server leaves its open connections up; a load that races a disconnect, and AirPlay's disconnect, leave
  the server running with its token.
- A second prepare does not end the first: two ffmpeg jobs run.
- Quitting during a session does not stop the receiver or ffmpeg.
- A subtitle's file extension goes into the URL and a header unchecked.
- Windows: the socket is dropped with the receiver's answer unread, so the goodbyes after the first are lost; and
  ffmpeg outlives a killed player (version 2 uses a kill-on-close job object).

**Port from** `src-skathi/src/cast/`, with the loopback receivers in `cast/fake.rs` and `dlna/fake.rs`. **Check.**
Quitting during a cast and during a prepare, on both systems.

### 13. The queue onto the television's other transport

**What.** With `keepSession`, `castCurrentFile` and `castOverDlna` (`src/lib/cast/session.ts`, `if (!keep)`) skip the
connect even when the next file goes over the other transport, so the load is sent over a connection nobody opened.
**Port.** `leaveTransport`, with version 2's tests "the queue onto the other transport of the same device". Never run
against a television with both faces in either version.

### 14. What reaches the television belongs to the load that sends it

- **Loads are not ordered**: an older file whose prepare ends later replaces the newer one, or starts again after a
  disconnect. DLNA's `attach_subtitle` attaches to whichever registration is current.
- **The title is read after the wait**, so it can be another file's.
- **`advancing`** is set for the whole load, so opening a file meanwhile does not end the session, and `poll()` does not
  look at it after its await.
- **A track switch during a move along the queue** takes the next file's title or tracks.
- **A prepared copy keeps the source's tags** (no `-map_metadata -1`); whether a receiver shows them is not checked.

**Port.** The attempt numbers of version 2's page and host ([rules/casting.md](rules/casting.md), "the television is
told the title of what it plays"). **Check.** Quick switches on a Cast device and a DLNA television, and a disconnect
while a slow one is starting.

### 23. What the review of version 2's casting found

The same code in version 1's `src-tauri/src/{cast,dlna}/`, `airplay*.rs` and `src/lib/cast*`. Version 2's tests
(`cast/tests.rs`, `dlna/tests.rs`, `airplay.rs`, `cast/*.test.ts`) are the place to start.

**Google Cast**

- The device check waits for ever on a frame whose body stalls, and waits out its six seconds after the receiver closed.
- A status of the media being replaced clears the pending LOAD, whose failure then matches nothing.
- A LOAD nobody answers waits for ever (version 2: 60 s).
- `Range: Bytes=0-1` gets the whole file: `parse_range` in `torrent/http.rs` takes only `bytes=`.
- A private file with no extension puts its name in the URL.
- A torrent is served with another type than the receiver was told.
- A request for the previous file counts as a fetch of the new one.
- The sweep's name request follows redirects, and any TLS service on port 8009 is listed as a television.
- Swept receivers appear late and leave after one missed answer.
- A film without sound cannot be prepared (`0:a:` is mapped as required).
- Two runs of `cast_prepare_tracks` share a partial file, and the cache's prune deletes a running prepare's.
- A cancel that comes too early or too late does not stop a prepare.
- An HLS load serves, and later deletes, any folder (`file.parent()`).

**DLNA**

- A renderer's URLs are fetched wherever they point, redirects included. Version 2 holds them to the local network
  (`dlna/trust.rs`).
- `PLAYING` beside `ERROR_OCCURRED` counts as playback, and one film's held seek and length carry into the next.
- A poll that comes back during a load is applied to the new film.
- A stop at the very end does not advance the queue.
- The mute always reads "not muted" (`muted: false` in `dlna/mod.rs`).
- A renderer that accepts the first `Seek` and ignores it plays from the beginning (version 2: `StartAt`), and nothing
  keeps the machine awake during a cast (version 2: `holdSystem`).
- A disconnect during a load leaves the server running.
- The last renderer never leaves the picker.
- A cut-off SOAP answer counts as success, and a refused `GetProtocolInfo` lists formats.
- The services of one description borrow each other's URLs.
- 59.9996 s is written as `0:00:60.000`.
- A subtitle can be attached to the next film.

**AirPlay**

- A seek to the last second reads as the end.
- One session's open or replace acts on the next.
- A line break in a track's name breaks the HLS master.

**The page and the cache**

- A private file's prepared copy can outlive its session: a failed delete is ignored, and nothing marks the copy.
- Late results of an earlier search or check show up.
- A renderer listing `VIDEO/MP4` is not a television, and a file named with `#` or `?` loses its extension.
- **Not checked in version 1**: a start, a queue move or a track pick answering for another; a replaced torrent start
  disconnecting the newer one; a refused queue move leaving the two sides on different files; repeat-all on one file
  ending the session; an AirPlay rendition nobody took staying in the cache.

**Check.** One session of each transport on a real television, with a disconnect while it is still starting.

## Watching together

### 15. A file of one's own that fails holds the room

**What.** A member in a room whose own file mpv cannot open reports "opening", so the room freezes for 45 s and then
calls them late: `syncNoteLoadFailed` judges only the room's own load. And `positionAt` (`src/lib/sync/protocol.ts`)
runs past the film's length. **Port.** `ownFailed` in `readinessOf`, at once for a file on disk and after the grace for
a link, then the way back with version 1's own `backToRoom` (`apply.svelte.ts`); and the cap in `positionAt`. **Check.**
A file mpv skips in a folder's queue must not trigger the way back.

## Subtitles, yt-dlp, announcements

### 18. yt-dlp on Windows, and `PATH`

**What.** `ytdlp_install` and `ytdlp_update` (`src-tauri/src/lib.rs`) start a console program without
`CREATE_NO_WINDOW`, so a console window should flash (*inferred*). `ytdlp_path` changes `PATH` while libmpv and the web
view read the environment. **Port.** `src-skathi/src/ytdlp.rs`: the flag, and no `PATH`, since the hook takes the
absolute path. **Check.** An install and an update on Windows, then a YouTube link on both systems.

### 19. Subtitle search

In `src-tauri/src/opensubtitles.rs`, `subs.svelte.ts` and `history.svelte.ts`; version 2's fixes are in the files of the
same names and `ytdlp.rs`.

- **Privacy**: the automatic search for a file under an excluded folder still sends its title, and judges whatever file
  is open by then.
- **The session**: a download can go out before the token is read; a renewal can write a token back after a sign-out; a
  401 on an old token can clear a newer session; a retry after a 401 uses whichever account is current.
- **Signing out**: a failed deletion is ignored, and the player says "signed out". The remembered password is not tied to
  its account.
- **Files**: `writable` can truncate a file of its fixed name; `free_name` gives an occupied name after `(99)`; removing a
  download deletes what the viewer saved over it; the provider's language and extension go into the name unfiltered,
  `../` included.
- **The network**: `base_url` and the download link are not held to HTTPS.
- **yt-dlp**: the first download is not checked against `SHA2-256SUMS`, and replaces the old copy before it is known to
  run. A copy that no longer runs can only be "updated" by running it.
- **Results**: an answer for an earlier file lands in the new dialog; a hash search says `hash` whatever
  `moviehash_match` says.

### 20. The announcement feed

In `src-tauri/src/announce.rs` and `src/lib/announce.svelte.ts`; version 2 has all of these fixed under the same names.

- **The download**: bounded only by `Content-Length`; media redirects are followed to any host; the media host is
  compared as a string prefix; the media command takes any path on an allowed host with the digest optional.
- **The serial floor**: a failed save is ignored; two reads, or two processes, compare against the same old floor.
- **Withdrawal**: the badge, an open notification and an open post stay, and their actions still act; a slow refresh can
  bring a withdrawn entry back; a post acts on links a correction removed.
- **Parsing**: a long run of spaces takes seconds; lengths are checked after parsing, English's included; `\*\*` closes
  bold; `2026-02-31` is a date.
- **The cache**: the read before the window has no deadline (version 2: 1.5 s); a signature that is too large reads as a
  missing one, so the old feed stays.

**Port** with the tests `a_body_without_length_stops_at_the_limit`, `a_redirect_is_not_followed` and
`announce.test.ts`.

## Notices

### 10. The Windows FFmpeg is LGPL-3.0-or-later

**What.** `licenses/manifest.json` and `scripts/gen-notices.mjs` say LGPL-2.1-or-later without version 3. That holds for
macOS; the Windows DLLs are BtbN's `lgpl-shared`, configured with `--enable-version3`. The several dozen libraries
linked into them are not listed. **Do.** Pin the build in `scripts/fetch-libs.ps1` (it takes `latest`), read
`ffmpeg -buildconf`, write a separate Windows entry with the LGPL-3.0 and GPL-3.0 texts, as version 2's manifest has.
