# mpv patches for version 2

Version 2 draws through mpv's render API with the gpu-next renderer. mpv has the
renderer half since PR #18845 ("libmpv: use the gpu-next renderer by default in the
render API", merged 2026-11-22) and not the target half, so the libmpv version 2 loads
is built from:

1. **mpv master** at one commit for both platforms, `412645e6e` (`v0.42.0-281-g412645e6e`,
   2026-12-14; until then the PR's head, `aade20e8c` on macOS and `a98335f5` on Windows).
   It is `MPV_COMMIT` in `scripts/build-macos-libs-v2.sh` and `mpv` in `windows-libmpv.txt`;
   the two move together.
2. Patches of ours, applied in this order:

| Patch | Platform | What it adds |
|---|---|---|
| `mpv-vulkan-render-api.diff` | macOS | `MPV_RENDER_API_TYPE_VULKAN` (`include/mpv/render_vk.h`, `video/out/vulkan/libmpv_vk.c`): mpv renders with gpu-next into Vulkan images the caller owns, on MoltenVK. Adds an overlay target (subtitles and OSD apart from the picture) and `picture_layout` (the element's whole layout scaled to the picture image). 9 files |
| `mpv-filter-start-pts.diff` | both | Tells the user filters where an hr-seek is going and where playback ends (`MP_FILTER_COMMAND_SET_START_PTS`, from `player/playloop.c`), so that the frames the player will drop are not enlarged, while the last frame before an `end`, `length` or A–B mark that a seek past it shows still is. For the two filters below. 4 files |
| `mpv-fphost.diff` | both | The `fphost` video filter (`video/filter/vf_fphost.c`): SDR 4:2:0 frames, from a hardware decoder or from memory, go to functions the host registered with `mpv_fp_host_filter_set`, several at a time, and its pictures go on in their place and order. Which network makes them is the host's business (`../neural`); a frame it refuses passes as it came, the reason in `vf-metadata/<label>/refused`. `fpmotion`, in the same file, takes HDR too, and Dolby Vision over a base layer of its own (profile 8) as the base is signalled (`sys_orig`): its pictures keep the RPU, so mpv reshapes a drawn frame as it does the film's. Profile 5 (an IPT base) and a frame with an enhancement layer (profile 7: mpv adds the layer after every user filter, matched by time, so a drawn frame would go without it) are refused as `dolbyvision`; `fpmotion` gives the host its reason in `mpv_fp_frame.refused`. 4 files |
| `mpv-vtsuperres.diff` | macOS | The `vtsuperres` video filter (`video/filter/vf_vtsuperres.m`): VideoToolbox's low-latency super resolution (macOS 26, Apple silicon), x2, for 8-bit and 10-bit SDR 4:2:0 sources up to 960×960; VideoToolbox frames out, which the renderer maps without a copy. A frame it cannot take passes through, the reason in `vf-metadata/<label>`. Exports `mpv_fp_vtsuperres_support` for the host. A session starts on a queue of its own, in a reference-counted state, so removing the filter never waits for it. Built only with the macOS 26 SDK; the library loads on macOS 15, where the filter passes everything through. 5 files |
| `mpv-d3d11-overlay.diff` | Windows | `MPV_RENDER_PARAM_D3D11_OVERLAY_FBO` (`render_d3d11.h`): subtitles and OSD drawn for a size the caller names into a second texture, left out of the picture. 7 files |
| `mpv-seek-resync.diff` | Windows | The first display-synced frame after a seek or a resume waits for its target time **before** it is drawn, not after: the frame a seek lands on stays until then instead of the next frame being held for about twice its time. 1 file: `video/out/vo.c` |

And three patches to a dependency of the Windows build, applied in this order:

| Patch | Platform | What it adds |
|---|---|---|
| `ffmpeg-meson-amf.diff` | Windows | To the same port: its AMF check stores 1 or 0, as every other check does, instead of a boolean, which the checks after it took for "not found": a requested AMF stopped the configuration |
| `ffmpeg-meson-libvpl.diff` | Windows | To the GStreamer meson port of FFmpeg (9.1): sets `libmfx` when libvpl is found, as FFmpeg's own `configure` does. Without it the port builds no QSV encoder at all |
| `ffmpeg-meson-static-deps.diff` | Windows | To the same port: a library FFmpeg's build takes from a subproject (dav1d, libxml2, zlib, bzip2) is built static, to be linked into FFmpeg's DLLs; given a shared FFmpeg meson built each as a DLL of its own |

Without the patch a route still runs: macOS `FPUI_ROUTE=gl` uses version 1's
libmpv; on Windows the host sees that the overlay target is missing and draws
subtitles into the picture.

And one patch to libplacebo, on macOS, applied right after its checkout:

| Patch | Platform | What it changes |
|---|---|---|
| `libplacebo-import-driver-props.diff` | macOS | `pl_vulkan_import` reads the device's `VkPhysicalDeviceDriverProperties` into `vk->driver_props`, as `pl_vulkan_create` does. 1 file: `src/vulkan/context.c` |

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

### `libplacebo-import-driver-props.diff`, why

mpv's Vulkan render API gives libplacebo the host's VkDevice through `pl_vulkan_import`,
which never filled `vk->driver_props`, so `driverID` was 0 on an imported device and every
workaround keyed on the driver was off. The one that matters here is MoltenVK's: libplacebo
waits on a VkFence per command rather than on the queue's timeline semaphore, because
MoltenVK reports timeline values reached too early (KhronosGroup/MoltenVK#2697, libplacebo
33b5dfa). Without it a pass's command looked finished while the GPU had not run it yet; the
pass's one-shot vertex buffer (`pl_pass_run_vbo`) was freed, and the next pass of the same
frame (each pass is submitted on its own) wrote its vertices into the same memory. The
earlier pass was then drawn with another pass's vertices: for one frame, triangles along
the diagonals of the picture and of its quarters, stairs of 64×32-source-pixel blocks, a
sheared grey or green copy of the frame. Fullscreen made it frequent, a window rare: the
upscaling chain behind a 3× enlargement is many more passes.

Measured on an M5 (MoltenVK 1.4.2, libplacebo at the pin), with an offscreen harness that
drives libmpv's Vulkan render API into 5120×2880 IOSurfaces at 30 fps and inspects every
frame: 24 corrupted frames in 18,000 without the patch, none with it; and in the app,
fullscreen, 5 in 10 minutes without it and none in 40 minutes with it.

Drop it when libplacebo reads the driver properties on import itself (not in its master
at the time of writing).

And one patch to FFmpeg itself, in both sets:

| Patch | Platform | What it changes |
|---|---|---|
| `ffmpeg-libdav1d-skip-frame.diff` | both | The libdav1d wrapper obeys `skip_frame` as it changes during decoding, not only as it was at `avcodec_open2`. 1 file: `libavcodec/libdav1d.c` |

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

The macOS build links libplacebo (7.398) and MoltenVK. `scripts/build-macos-libs-v2.sh`
(`scripts/build-macos-libs-v2.sh`) builds this libmpv and its whole closure from pinned
sources into `src-skathi/lib`, applying `mpv-vulkan-render-api.diff` to the mpv commit
above, then `mpv-filter-start-pts.diff`, `mpv-fphost.diff` and `mpv-vtsuperres.diff`, `libplacebo-import-driver-props.diff` to
libplacebo and `ffmpeg-libdav1d-skip-frame.diff` to FFmpeg; a development build points `MPV_LIB_DIR` at that directory.

The Windows set is built by `scripts/build-windows-libs.ps1`, in CI by
`.github/workflows/windows-libs-v2.yml`: mpv's own Windows CI recipe at that commit with
`mpv-d3d11-overlay.diff`, `mpv-seek-resync.diff`, `mpv-filter-start-pts.diff` and
`mpv-fphost.diff` applied, every dependency a meson subproject, and FFmpeg built as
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
