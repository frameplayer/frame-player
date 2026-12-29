# mpv patches for version 2

Version 2 draws through mpv's render API with the gpu-next renderer. mpv has the
renderer half since PR #18845 ("libmpv: use the gpu-next renderer by default in the
render API", merged 2026-11-22) and not the target half, so the libmpv version 2 loads
is built from:

1. **mpv master** at one commit for both platforms, `58b912f0c` (`v0.42.0-319-g58b912f0c`,
   2026-12-25). It is `MPV_COMMIT` in `scripts/build-macos-libs-v2.sh` and `mpv` in
   `windows-libmpv.txt`; the two move together, and with them libplacebo, `8c3c0579`
   (`v7.387.0-379`) on both.
2. Patches of ours, applied in this order:

| Patch | Platform | What it adds |
|---|---|---|
| `mpv-vulkan-render-api.diff` | macOS | `MPV_RENDER_API_TYPE_VULKAN` (`include/mpv/render_vk.h`, `video/out/vulkan/libmpv_vk.c`): mpv renders with gpu-next into Vulkan images the caller owns, on MoltenVK. Adds an overlay target (subtitles and OSD apart from the picture) and `picture_layout` (the element's whole layout scaled to the picture image). 9 files |
| `mpv-filter-start-pts.diff` | both | Tells the user filters where an hr-seek is going and where playback ends (`MP_FILTER_COMMAND_SET_START_PTS`, from `player/playloop.c`), so that the frames the player will drop are not enlarged, while the last frame before an `end`, `length` or A–B mark that a seek past it shows still is. For the two filters below. 4 files |
| `mpv-fphost.diff` | both | The `fphost` video filter (`video/filter/vf_fphost.c`): SDR 4:2:0 frames, from a hardware decoder or from memory, go to functions the host registered with `mpv_fp_host_filter_set`, several at a time, and its pictures go on in their place and order. Which network makes them is the host's business (`../neural`); a frame it refuses passes as it came, the reason in `vf-metadata/<label>/refused`. `fpmotion`, in the same file, takes HDR too, and Dolby Vision over a base layer of its own (profile 8) as the base is signaled (`sys_orig`): its pictures keep the RPU, so mpv reshapes a drawn frame as it does the film's. Profile 5 (an IPT base) and a frame with an enhancement layer (profile 7: mpv adds the layer after every user filter, matched by time, so a drawn frame would go without it) are refused as `dolbyvision`; `fpmotion` gives the host its reason in `mpv_fp_frame.refused`. 4 files |
| `mpv-vtsuperres.diff` | macOS | The `vtsuperres` video filter (`video/filter/vf_vtsuperres.m`): VideoToolbox's low-latency super resolution (macOS 26, Apple silicon), x2, for 8-bit and 10-bit SDR 4:2:0 sources up to 960×960; VideoToolbox frames out, which the renderer maps without a copy. A frame it cannot take passes through, the reason in `vf-metadata/<label>`. Exports `mpv_fp_vtsuperres_support` for the host. A session starts on a queue of its own, in a reference-counted state, so removing the filter never waits for it. Built only with the macOS 26 SDK; the library loads on macOS 15, where the filter passes everything through. 5 files |
| `mpv-d3d11-overlay.diff` | Windows | `MPV_RENDER_PARAM_D3D11_OVERLAY_FBO` (`render_d3d11.h`): subtitles and OSD drawn for a size the caller names into a second texture, left out of the picture. 7 files |
| `mpv-seek-resync.diff` | Windows | The first display-synced frame after a seek or a resume waits for its target time **before** it is drawn, not after: the frame a seek lands on stays until then instead of the next frame being held for about twice its time. 1 file: `video/out/vo.c` |
| `mpv-perf-on-demand.diff` | both | The renderer asks libplacebo for the times of its passes only for 10 s after something read `vo-passes`. The first read after a pause answers with the last times known, or none. 1 file: `video/out/gpu_next/video.c` |

And three patches to a dependency of the Windows build, applied in this order:

| Patch | Platform | What it adds |
|---|---|---|
| `ffmpeg-meson-amf.diff` | Windows | To the same port: its AMF check stores 1 or 0, as every other check does, instead of a boolean, which the checks after it took for "not found": a requested AMF stopped the configuration |
| `ffmpeg-meson-libvpl.diff` | Windows | To the GStreamer meson port of FFmpeg (9.1): sets `libmfx` when libvpl is found, as FFmpeg's own `configure` does. Without it the port builds no QSV encoder at all |
| `ffmpeg-meson-static-deps.diff` | Windows | To the same port: a library FFmpeg's build takes from a subproject (dav1d, libxml2, zlib, bzip2) is built static, to be linked into FFmpeg's DLLs; given a shared FFmpeg meson built each as a DLL of its own |

Without the patch a route still runs: macOS `FPUI_ROUTE=gl` uses version 1's
libmpv; on Windows the host sees that the overlay target is missing and draws
subtitles into the picture.

And two patches to libplacebo, applied right after its checkout:

| Patch | Platform | What it changes |
|---|---|---|
| `libplacebo-timers-on-demand.diff` | both | A render pass gets a GPU timer only while something listens to the times (`pl_render_params.info_callback`). 2 files: `src/dispatch.c`, `src/renderer.c` |
| `libplacebo-vulkan-frame-batch.diff` | macOS | The passes of one frame share a command buffer; libplacebo submits one per pass. 1 file: `src/vulkan/gpu_pass.c` |

### `mpv-seek-resync.diff`, why

With `video-sync=display-resample` (the Windows host's default) the first frame after a seek is not
display-synced and the second one is. mpv queues that second frame about 41 ms before its target time
and waits for the target in `render_frame` **after** `draw_frame()`. Through `vo_libmpv` the draw is
what hands the frame to the host, which renders on every refresh without blocking for the target
time (`MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME` 0) and so shows it at its next refresh: the wait held
back only the count of the frame's vsyncs. The frame the seek landed on left the screen after 1 to 3
refreshes and the next one stayed 13 to 18 (240 Hz, 23.976 fps: about twice its time, +25 to 42 ms),
on the third frame after every seek; mpv's own A/V accounting saw no error. The patch moves that one
wait before the draw, for that one frame (`sync_target` set: the first display-synced frame after
one that was not), so the landing frame stays until the target, where the jump hides it. Every
other frame keeps the old order.

Measured on the Windows test PC (240 Hz, frame-numbered clips captured at the display rate, 17
seeks per run, arrow keys and the seekbar's exact seek), mpv `412645e6e` unpatched → patched, seeks
with a frame held at least 1.5 times its time: 1080p 23.976 10 → 0, 1080p 25 15 → 0, 1080p 60
12 → 0, 23.976 at a 60 Hz cadence 17 → 0, 4K HEVC 0 → 0, paused seeks and bursts 12/22 → 0/22.
Unchanged: 68 s of steady play (nothing dropped, delayed or mistimed), A/V settling after a seek,
pause, resume, 1.5× and `video-sync=audio`. Not measured: a real 60/144 Hz or variable-refresh
display, standalone mpv (whose first frame after a seek would show a few ms later with it).

macOS needs no such patch: its host runs `video-sync=audio`, where no frame is display-synced.
Drop it when mpv orders the wait before the draw for render-API callers that do not block.

### `libplacebo-timers-on-demand.diff`, `mpv-perf-on-demand.diff` and `libplacebo-vulkan-frame-batch.diff`, why

libplacebo reads two timestamps per render pass whether or not anyone asks, and submits a
command buffer per pass "for better intra-frame granularity". On MoltenVK a timestamp is a blit
encoder of its own and a submission a Metal commit: a 4K film at 30 fps cost 510 blit encoders and
150 commits a second beside its 150 render encoders. Nothing reads the times but the statistics
overlay and the developer runs, so they are taken on request (mpv always passes a callback, hence
its half of the change), and the passes of a frame go in one command buffer, submitted by the
`pl_gpu_flush` mpv ends a frame with, by a pass for another queue or by whoever waits: 90 blit
encoders and 60 commits.

Measured on an M3 Max (macOS 26.5), an offscreen harness that drives the Vulkan render API at
2800×1600, instructions of the whole process per frame drawn, the set before and with both:

| Clip | Before | With |
|---|---|---|
| 4K 30 fps HEVC, HDR10 | 4.84–4.95 M | 3.31–3.32 M |
| 1080p 30 fps H.264 | 4.08–4.11 M | 2.67–2.68 M |

In the player itself, a 4K HDR10 film with subtitles in a 1136×639 window, the whole process: 272–275
million instructions a second before, 200–208 with both. Memory does not change.

Each pass has its vertices in a buffer that is given back when its command has finished, so a buffer
given back early draws one pass with another's vertices. Checked with a still 1080p picture enlarged to
5120×2880 with a line of text over it, every eighth row of each frame compared with the first: none of
18,000 frames at 30 fps differed. The same check with vertex buffers given back at once, on purpose,
found 297 frames of 300. On Windows only the timers go (the batch is Vulkan's), and what that saves
there is not measured.

`libplacebo-vulkan-frame-batch.diff` depends on libplacebo reading the driver of an imported
device (its `317e7fd1`, in the pin): that is what makes it wait on a fence per command on MoltenVK,
whose timeline semaphores are reported reached too early (KhronosGroup/MoltenVK#2697).

Drop the first two when libplacebo times passes on request; the third when it batches them.

And three patches to FFmpeg itself, the first two in both sets, the third on macOS:

| Patch | Platform | What it changes |
|---|---|---|
| `ffmpeg-libdav1d-skip-frame.diff` | both | The libdav1d wrapper obeys `skip_frame` as it changes during decoding, not only as it was at `avcodec_open2`. 1 file: `libavcodec/libdav1d.c` |
| `ffmpeg-hevc-hwaccel-no-mvf.diff` | both | The HEVC decoder allocates a frame's table of motion vectors only when it decodes in software. 2 files: `libavcodec/hevc/refs.c`, `libavcodec/hevc/hevcdec.c` |
| `ffmpeg-videotoolbox-async.diff` | macOS | VideoToolbox works on several frames at once when `hwaccel_flags` has the new `async`, which the player sets. 4 files: `libavcodec/{videotoolbox.c,vt_internal.h,avcodec.h,options_table.h}` |

### `ffmpeg-libdav1d-skip-frame.diff`, why

On an exact seek mpv sets `AVCodecContext.skip_frame` to `nonref` for every packet before the
target and back for the target's (`vd_lavc.c`, "hr-seek framedrop"). FFmpeg's H.264 and HEVC
decoders read the field per frame; its dav1d wrapper passed it on once, at opening, so for AV1
decoded in software the request did nothing and every frame of the group of pictures was decoded
and handed over. The patch reads the AV1 frame headers itself and leaves a frame out before dav1d
sees it when nothing refers to it (`refresh_frame_flags` is 0). What is referred to is decoded as
before, so the frame a seek lands on and those after it are the same.

It comes from [deckard-ffmpeg](https://github.com/timsoret/deckard-ffmpeg) (commits `84b17cd338`
and `47f6338d59`, Tim Soret, LGPL-2.1-or-later), written for FFmpeg 9.1 (it was
carried on 8.1.2 before the sets moved to 9.1). Changes of ours; the first three are about a keyframe sent ahead of its display (a forward
keyframe), whose slot has to be known for the header that later shows it to be kept:

- The headers are read in every packet. The original stopped reading them while nothing was being
  skipped, and skipping can start later without a flush.
- A reserved OBU type is passed over, as the specification asks of a decoder. The original gave up
  on the packet there, skipping nothing in it and missing what followed.
- Where a packet cannot be read to its end, every slot counts as holding such a keyframe until a
  frame that was read takes it; and a second one no longer erases the first one's slot.
- The HDR light level and mastering display reach dav1d also when the frame they came with is left
  out: they hold until sent again, and the original lost the new values with the frame.
- Captions and HDR10+ (T.35) go when the shown frame they belong to goes. The original kept them if
  anything else of the packet was kept, and they ended up on the next frame.
- A packet with side data and no payload is released. The original leaked it.

Measured on an M3 Max with FFmpeg 8.1.2 and dav1d 1.5.4, a public 4K60 10-bit HDR10 clip (a
keyframe every 5.35 s), 12 exact seeks, median, the fields set as mpv sets them:

| Decoder threads | Without | With |
|---|---|---|
| 2 | 1165 ms | 620 ms |
| 3 (the hover preview's) | 870 ms | 440 ms |
| 4 | 670 ms | 350 ms |
| all | 380 ms | 350 ms |

Frames handed over per seek: 150 against 76. Compared frame by frame with a plain decode of the
same file, on that clip, on two SVT-AV1 ones (overlays; film grain) and on two libaom ones with
forward keyframes (`--enable-fwd-kf=1 --fwd-kf-dist`): 30 seeks each with the 24 frames after the
target, and a pass with skipping switched on and off at random. No frame differed, nor with a
reserved OBU put in front of every packet. A file the graphics hardware decodes gains nothing.

Drop it when FFmpeg's own wrapper follows `skip_frame` (not in its master at the time of writing).

### `ffmpeg-hevc-hwaccel-no-mvf.diff`, why

Each frame of an HEVC film carries a table of motion vectors, up to 6 MB at 4K, which only
FFmpeg's own decoder fills and reads. With hardware decoding it was allocated all the same, for
every frame the decoder holds. A frame decoded in software after a hardware
one finds no table there and predicts without it, as it does for a missing reference.

Measured on an M3 Max, a 4K HDR10 film in the harness above: the process takes 695 MB against
758 MB. The decoded pictures are the same (MD5 of the frames, VideoToolbox and software). A film
that is not HEVC, or that is decoded in software, gains nothing.

Drop it when FFmpeg does the same.

### `ffmpeg-videotoolbox-async.diff`, why

FFmpeg sends VideoToolbox a frame and waits for it before it parses the next packet, so the decoder
stands idle between frames. An exact seek and a step back decode from the previous keyframe, and
that wait is most of their time. The scrub engine (`../scrub`) covers only local H.264 and HEVC;
links, torrents, filtered films, VP9 and AV1 go through mpv.

**How it works.** With `AV_HWACCEL_FLAG_ASYNC` a frame is sent with
`kVTDecodeFrame_EnableAsynchronousDecompression` and waited for in FFmpeg's own hook for that
(`hwaccel_priv_post_process`), which runs when the frame leaves the decoder. No output is delayed for
it: the frames under way are those the decoder holds anyway, for reordering and in its frame threads
(mpv's `hwdec-threads`, 4 by default), and never more than 16.

- The callback runs on VideoToolbox's thread and holds a reference to the frame's buffer, so a flush
  or a close with frames under way is safe. A session is waited for before it is invalidated.
- An error comes from `avcodec_receive_frame` in place of its frame, which mpv counts toward its
  software fallback as it does one from `avcodec_send_packet`. An error of a frame nobody is given
  (after a seek into the middle of a group) is not reported.
- A session that failed is replaced before the next frame of any kind, as in the synchronous path.
  Before a keyframe everything under way is waited for first, so that an earlier frame's failure is
  known by then. Without this one bad packet before a seek cost the frames after it:
  VideoToolbox failed frames already queued behind the new keyframe. An I picture counts too: H.264
  flags only an IDR one at that point, and in an open GOP one bad packet right before the I picture
  cost the whole group behind it (175 frames of 200 against 198; 199 with the wait). Codecs with
  keyframes only (ProRes) skip the wait.
- The callback logs nothing: it may run while the decoder closes, after its frame threads' contexts,
  the log's among them, are freed. The status is kept with the frame and logged when it is output.
- The data is copied for each frame, because the decoder reads it after the call returns.
- A second field waits for the first. When only the second fails the first one's picture is output, as
  in the synchronous path. That path has not run: an M3 Max refuses a session for
  interlaced H.264, with the flag or without, and FFmpeg decodes it in software.

**How it is turned on.** `init` in `../src/macos/mpv.rs` sets `vd-lavc-o=hwaccel_flags=+async`, and the
preview core takes it from there (`preview_host.rs`, `carried`). A viewer's own `vd-lavc-o` replaces it.
For `ffmpeg` it is `-hwaccel_flags +async`. mpv needs no patch.

Measured on an M3 Max, macOS 26.5, FFmpeg 9.1, mpv at the pin, in an offscreen harness that draws
through the Vulkan render API: time from the command to the frame on a paused film, 12–14
`absolute+exact` seeks to random places and as many `frame-back-step`s, medians in ms. Two numbers are
two runs, in the order off, on, on, off:

| Clip | Seek, off | Seek, on | Step back, off | Step back, on |
|---|---|---|---|---|
| H.264 1080p30, keyframe every 2 s | 118, 127 | 49, 49 | 185, 128 | 83, 62 |
| H.264 1080p30, every 20 s | 605 | 303 | 1964 | 754 |
| HEVC 2160p30 HDR10, every 2 s | 63, 73 | 39, 40 | 97, 92 | 60, 56 |
| HEVC 2160p30 HDR10, every 10 s | 156, 206 | 99, 104 | 681, 621 | 308, 305 |
| VP9 2160p60, every 2 s | 476 | 210, 221 | 790 | 313, 318 |
| AV1 1080p30, every 5 s | 393 | 216 | 337 | 193 |

Decoding alone (`ffmpeg`, 4 threads): H.264 334 → 769 fps, HEVC 464 → 695, VP9 80 → 170. With one
thread the reordering alone gives 554, 632 and 85. More than 4 threads add nothing to decoding.
`hwdec=videotoolbox-copy` gains the same on H.264 (111 → 47 ms). Playing at normal speed costs the
same: 4.0–4.1 million instructions a frame for H.264 either way, 4.7 against 4.7–4.9 for HEVC, 3.9–4.0
for VP9; the process's memory is within 10 MB in all of them.

In the player, over HTTP from the same machine (ten exact seeks on a paused film, medians): VP9 2160p60
546 → 295 ms, HEVC 2160p HDR10 with a keyframe every 10 s 210 → 115, H.264 1080p with one every 20 s
667 → 221. The exact frame of a hover (`--preview-selftest --playback`, H.264 1080p) 101 → 36 ms. A
stepping session of the page still decodes in software (`app/src/lib/frame-step.svelte.ts`), so a step
back there gains nothing from this.

Checked against the synchronous path: `framemd5` equal on H.264 (B-frames, none, open GOP, a change of
resolution), HEVC, VP9, AV1, ProRes and a cut file; random seeks in libavcodec and in libmpv land on
the same pictures; no leak and no hang in seeks, flushes and closes with frames under way; no report
from ThreadSanitizer. In an H.264 file with overwritten bytes 8 more frames came out than without the
flag, all equal to the undamaged file's, and none fewer.

Not checked: other chips (M1, M2, Intel), macOS 15, sleep with frames under way,
an hour of playback. A frame VideoToolbox took and never returned would be waited for without end, as
the synchronous path waits for it.

Drop it when FFmpeg has an asynchronous VideoToolbox of its own (not in its master at the time of
writing; the one from 2015 on its mailing list was for the API before `hw_device_ctx`).

The macOS build links libplacebo and MoltenVK. `scripts/build-macos-libs-v2.sh` builds this
libmpv and its whole closure from pinned sources into `src-skathi/lib`, applying the macOS
patches of the tables above in the order of its `mpv_patches`, `libplacebo_patches` and
`ffmpeg_patches`; a development build points `MPV_LIB_DIR` at that directory. Its FFmpeg reads
DASH manifests with the system's own libxml2.

The Windows set is built by `scripts/build-windows-libs.ps1`, in CI by
`.github/workflows/windows-libs-v2.yml`: mpv's own Windows CI recipe at that commit with
`mpv-d3d11-overlay.diff`, `mpv-seek-resync.diff`, `mpv-filter-start-pts.diff`, `mpv-fphost.diff`
and `mpv-perf-on-demand.diff` applied, every dependency a meson subproject, and FFmpeg built as
DLLs beside `libmpv-2.dll` with `ffmpeg.exe`. Its pins are `windows-libmpv.txt` and
`windows/libs.lock`; `windows/ffnvcodec` and `windows/vpl` are the meson files laid over
two sources that have none (NVIDIA's codec headers, Intel's libvpl dispatcher). Measurements and the
decisions behind both routes: [docs/native-frames.md](../../docs/native-frames.md).

### `vtsuperres`, measured

M3 Max, macOS 26.5, a 3400×2000 window, hardware decoding. The processor takes
only x2 on macOS 26.5 (`supportedScaleFactorsForFrameWidth:frameHeight:` answers
nothing for 1280×720 and above), only `'420v'`, and a size the class bounds by
`maximumDimensions` (960×960) and `minimumDimensions` (96×96). The first session in
a process takes about 0.5 s (the model is loaded; up to 1.5 s seen in a probe), later
ones 20–65 ms; frames pass through meanwhile. `vf remove` during that start used to wait
for its end on the caller's thread, the page's: 252 ms measured on a cold start, and
549–573 ms with the start held at 800 ms on purpose; it no longer waits (0.4–23 ms, the
chain's rebuild, in the same runs). Per frame: 2.1–3.5 ms on average, 5.7 ms at
most outside a start, for 480p, 576p and 540p at 24 and 60 fps, with no dropped,
delayed or mistimed frame. A frame-back-step costs 31–33 ms with the filter against
22 ms without (215 ms before the filter learned where an hr-seek goes). The full
`VTSuperResolutionScaler` was measured too and left out: x4 only, 156 ms a frame at
480p and 590 ms at 1080p.

Open: mpv's `window` screenshot mode, taken in the first seconds after an exact seek
while paused, drew the top rows of the picture black with a band of noise in 5 runs of
5 with the frame-skipping on and 0 of 3 with it off. The screen showed the right
picture each time (captured by the system), and the `video` and `subtitles` modes,
the two the player uses, were right.
