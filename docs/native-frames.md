# Handing mpv's frames to a native UI framework

What version 2's picture path rests on: the decisions, the rules for whoever produces the frames, the color
options, pacing, and what is still open. The path itself is `src-skathi/src/macos/{mpv,child}.rs` and
`src-skathi/src/windows/mpv.rs`; the switches named `FPUI_*` are in
[src-skathi/README.md](../src-skathi/README.md), "Developer switches".

The measured prototypes, every matrix against version 1 and other players, the Skathi defects (all closed) and
the recipes for the throwaway probes were here until commit `e94526e3`:
`git show e94526e3:docs/native-frames.md`.

Numbers are measured unless marked *inferred* or *from source*. Two machines: an Apple M3 Max laptop (built-in
XDR display, 120 Hz) and a Windows 11 desktop with an RTX 5080 and a 3840×2160 240 Hz display in HDR (SDR white
240 nits, peak 1000 nits). No other GPU was measured.

## Decided for version 2

- **The renderer is gpu-next on both systems, through mpv's render API.** That is mpv PR #18845
  (`MPV_RENDER_PARAM_RENDERER`), carried as a patch until it is merged; a change of its API before the merge
  means a change of the patch. Patches: [src-skathi/patches/README.md](../src-skathi/patches/README.md).
- **Windows: gpu-next on D3D11**, on a device of our own, with a libmpv of our own build (a prebuilt one cannot
  carry the patch).
- **macOS: a Vulkan render API by our patch** (`mpv-vulkan-render-api.diff`) over MoltenVK. The client gives a
  `VkImage` made from Metal memory and a timeline semaphore exported as an `MTLSharedEvent`. The OpenGL render
  API is only a fallback for measuring (`FPUI_ROUTE=gl`): OpenGL 4.1 has no compute shaders, so part of gpu-next
  is missing there.
- **The picture reaches the screen through `<sk-layer>`**: mpv draws at the window's size into a layer of ours
  under a transparent page. `<sk-surface>` stays as a reference for measurements only.
- **The macOS window takes its drawables through `MetalFrameSource::NextDrawable`** (`src/macos/app.rs`): three
  screen-sized drawables instead of five, −50 to −55 MiB, and no stretched page frame in a live resize, where
  `DisplayLink` showed 52–55 a run.
- **mpv stays the player.** A/V sync, seeking, libass, the cache, the scripts and the format coverage are what a
  decoder-only path would have to rebuild.
- **Deferred until version 2 is stable: libplacebo backends of our own for Metal or D3D12.** They would be tested
  on far less hardware than libplacebo's Vulkan and D3D11; the gain would be platform features (MetalFX,
  DirectSR).
- **Not decided: a lighter mpv render set as the default** ("A lighter render set in the port", below).

### Why the layer and not the surface

| | `<sk-surface>` | `<sk-layer>` |
|---|---|---|
| macOS, 2160p PQ, screen-sized: memory, app GPU time | 1935 MiB, 17.9 % | 1718 MiB, 12.2 % |
| Windows, 2160p HDR10: GPU memory, GPU time | 1684 MiB, 7.67 % | 1228 MiB, 6.26 % |
| The window under HDR | half float, about 3× the swap chain | stays 8-bit |
| mpv's scalers and the upscaler | do nothing: mpv draws at about the video's size and Skathi stretches it | act, at the window's size |
| Subtitles and OSD | need an overlay pass to be sharp | drawn by mpv into the picture |

At 1080p and in the mini player on macOS the two are within 1–3 % in memory.

### The layer's own rules

- **macOS: `framebufferOnly` is turned off when the layer is made**, before its first drawable. MoltenVK cannot
  import a compressed drawable: 3 of 8 PQ launches showed nothing.
- **macOS: EDR properties of the layer change on the main thread only.**
- **macOS: the peak comes from the *potential* headroom.** The current one stays 1.0 until EDR content is on
  screen, so a target taken from it never leaves SDR.
- **macOS: two drawables take both `maximumDrawableCount = 2` and the release of imports nobody uses**, through
  `MPV_RENDER_PARAM_VULKAN_RETIRE` (`src/macos/mpv.rs`, `FPUI_CHILD_EVICT`). The cap alone leaves the imports
  holding the old drawables. Not checked with 60 fps, fullscreen or the mini player.
- **`attach` can be called again** for another window (the mini player's panel) or after a device loss: nothing
  made in it may be assumed to be made once.
- **`on_display_change` can report before the first frame.**
- **Windows: a layer never calls DirectComposition's `Commit` itself**; Skathi commits it with the page's frame.
  Before skathi `beab4bb5` the layer was one refresh behind the page while the window grew; not measured since.
  On macOS the layer moved in the page's frame in 275 of 275 captured frames of a live resize.

## The D3D11 render API (Windows)

- `MPV_RENDER_PARAM_D3D11_INIT_PARAMS` is 21 (`{ void *device }`, at create), `MPV_RENDER_PARAM_D3D11_FBO` is 22
  (`{ void *tex }`, per call). Without the first, create answers −4, which reads like "no backend" and is not.
- **Create the device without `D3D11_CREATE_DEVICE_SINGLETHREADED`.** `d3d11va` decodes on it from mpv's thread;
  with the flag mpv falls back to `d3d11va-copy` and says so only in its log.
- **Nothing else uses the immediate context during an `mpv_render_*` call**, and mpv does not restore its state.
- **An sRGB target format is refused on every call (−18), and the frame stays pending**, so a loop that retries
  spins (9692 calls in one probe). Check the format once and stop.
- **`MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME` (12) defaults to 1** and sleeps in the render call until the frame is
  due, about 41 ms at 24 fps. Pass 0; the pacing is ours.
- **Skathi's own `d3d11_device()` cannot be used for mpv** (*from source*): it is D3D11On12, which has no video
  interfaces, so hardware decoding would lose its zero copy.
- Cost of a frame: 0.3 ms of CPU; 0.4 ms of GPU at 1080p SDR, 1.4 ms at 4K HDR.
- GPU timestamp queries need a `Flush` of their own after the end query, or they read one frame period.

## The Vulkan render API (macOS)

`include/mpv/render_vk.h` in the patch documents every field. The client owns the instance, the device, one queue
family, the images and the semaphores.

- **Success guarantees that the release signal was submitted.** `INVALID_PARAMETER` and `UNSUPPORTED` touched
  nothing. After `GENERIC` the image was acquired and its signal cannot be relied on: retire it.
- **Retire an image before destroying it.** Retire returned before mpv's last release value was visible until the
  backend waited for it (2 of 3 runs failed).
- **`SKIP_RENDERING` waits for nothing and signals nothing**: a skip is not a release.
- **Enable `synchronization2` on the device**, or libplacebo's fallback barriers fail validation.
- **Import with `VkImportMetalIOSurfaceInfoEXT`.** On MoltenVK 1.4.2 an image imported through
  `VK_EXT_external_memory_metal` accepts every call and leaves the IOSurface at zero (fixed on MoltenVK's main).
- About 30 "no memory bound" validation errors with VideoToolbox are libplacebo's own imported decoder planes,
  and known.
- KosmicKrisp (Mesa 26.3.1) cannot replace MoltenVK here (*from source*): no `VK_EXT_metal_objects`, no public
  shared event.
- It costs more than the OpenGL path did: 1.4–1.6× its GPU time and 73–93 MiB more footprint, at the same cadence
  and color. Not broken down.
- Latencies of the shared event: Vulkan signal to Metal wait 0.28–0.33 ms, Metal signal to Vulkan wait
  0.13–0.25 ms.

## Rules for the producer

These hold for any ring of textures shared with a consumer on another queue or API: today the measurement routes
and whatever is built on `<sk-surface>`'s contract. Rules 4, 6 and 7 hold for the layer as well.

1. **One fence (Windows) or `MTLSharedEvent` (macOS) per texture, never one for the ring.** With one, "wait until
   my slot's last frame was released" is satisfied by the producer's own later signal, and it overwrites frames
   nobody has copied. On Windows that deadlocked at frame 296. On macOS 224 of 490 frames were wrong, and every
   wrong one was a *later* frame, whole: a test that looks for tearing passes. Values per texture only rise.
2. **Wait only for the release of the last frame that was accepted (`Ok`).** A frame refused with `Busy` was never
   queued and is never released; waiting for it hangs for good.
3. **After `Busy` the texture is still ours.** While playing, skip the frame; if it must be seen (a pause, a frame
   step), present it again.
4. **Hand over a frame only after its `wait` signal is submitted.** A value that never arrives stops that surface.
   After a failure that can be recovered from, signal the wait without showing the frame. A dead device retires
   the whole generation.
5. **A step or a pause is done when a `Presented` event arrives with an id at or after the first present that
   followed the command.** mpv presents twice for a paused step (the frame, then a redraw), and the redraw may
   supersede the first.
6. **On `Hidden`, stop rendering but keep the loop turning** ("Frame pacing"), and draw the current frame once when
   the window is visible again.
7. **On the first Windows `DeviceLost`, stop submitting; a second one says the new device is ready** (about 0.5 s
   later). Opening a texture in between answers `NoDevice`. Then make new fences and reopen every texture: a fence
   shared with the removed device read `UINT64_MAX` for good. mpv's own device was not affected.
8. **Render at `info().width × height` and make the ring again when it changes.**

**Windows, the set-up to use:** textures (`D3D11_RESOURCE_MISC_SHARED_NTHANDLE`, no keyed mutex) and one fence per
texture *created in D3D11 and opened in D3D12*. The other way round, D3D11's `Signal` blocked its thread for about
4.2 ms. **Wait for the slot on the CPU**: a wait on the GPU never blocks, so work piles up and frames arrive in
bursts (45 ms against 12.4 ms at the median). Both sides must be on one adapter: compare LUIDs.

**macOS:** the order of accesses to an IOSurface between two queues comes from the shared event only, never from
the order of the commits.

### Skathi's frame contract

- `Busy`, `FormatMismatch`, `DeviceChanged` and `Timeout` are decided before anything is queued: neither the wait
  nor the release of that frame will ever be submitted. Every present that returned `Ok` gets its release, in
  order, even if it was never shown.
- `release` means "my copy finished". It is the only way to know that a texture may be written again.
- Frames are half float, linear, BT.709 primaries, **1.0 = SDR white**, straight alpha. Values above 1.0 and below
  0 are allowed; Skathi converts to scRGB itself.
- Skathi does not check that fence values rise.
- `info.content_headroom()` is the peak to tone-map to; it reports the display's headroom even for SDR content.

### Frame events

- While a `FrameWatch` is held, every accepted present ends in exactly one event, in the order of the ids. None is
  promised at teardown: presents still in flight when the watch is dropped get none.
- `Dropped` has a reason: `Superseded`, `Hidden`, `DeviceLost`, `Closed`.
- `Presented` is `Exact` or `Estimated`. On Windows 75–80 % are `Estimated` by default, and a late frame is then
  reported on the refresh it missed; `exact_frame_feedback(true)` makes them exact and costs about one refresh.
- `shown_at` is the system's time for the refresh, not light on the panel. It is in `skathi::monotonic_ns()`, the
  clock of mpv's `mp_raw_time_ns`; `mpv_get_time_ns` starts anywhere, so take the offset once.
- The callback runs on a thread of Skathi's. Keep it short, and **never call `report_swap` from it** (below).

## Color and HDR

### What to configure

| Target | Options |
|---|---|
| macOS layer, EDR (extended linear) | `target-trc=linear`, `target-prim=bt.709`, `target-peak` = 203 × headroom, `hdr-compute-peak=no` |
| macOS layer, SDR (8-bit) | `target-trc=srgb`, `target-prim=bt.709`, `target-peak=203` |
| Windows layer, HDR10 swap chain | `target-trc=pq`, `target-prim=bt.2020`, `target-peak` = the display's peak, `hdr-reference-white` = the desktop's SDR white, `hdr-compute-peak=no` |
| Windows layer, SDR (8-bit) | `target-trc` as the interface set it, `auto` when it set none (`FPUI_SDR_TRC` overrides; a forced `srgb` lifted the shadows), `target-prim=bt.709`, peak and white `auto` |

They are set again whenever the mode, the white level or the peak changes.

- **Set `hdr-reference-white` explicitly on Windows.** `auto` needs a window of mpv's on the display. Without it
  SDR white lands at 203 nits on a 240-nit desktop: 0.82 of the interface's white, against 0.97 with it.
- **In a linear target 1.0 is 203 nits**, which is where HDR's reference white belongs on SDR white. A peak above
  203 lets highlights through above 1.0; the tone-mapping curve acts only above the peak.
- **`target-trc=linear` honors `target-peak` through the render API, but not in mpv's own window**, where the peak
  is ignored. A number taken from `mpv` on the command line does not carry over.
- **`scrgb` is absolute**: 1.0 = 80 nits, not SDR white. In the old `gpu` renderer it means 10 000 nits.
- **`hdr-compute-peak=no`.** In the old renderer `auto` is an exposure for the whole frame, which only darkens (one
  patch frame came out at 0.603). gpu-next's own peak detection was not measured in version 2.
- **SDR goes out as 8-bit, not through an EDR window**, where its black was lifted to 18 of 255; the 8-bit path
  puts it at 0. `target-contrast=inf` removes the same lift when a wide target is needed.
- **Do not judge color from mpv's own screenshots**: they stop at 1.0 and render with other settings than the
  screen. Capture the composed desktop in half float.
- Against version 1 on Windows, 27 of 33 patches match. The six that do not are SDR BT.2020 and differ by the
  display's gamut. Mid-gray still depends on the path (120 to 134 against version 1's 121). The checks after that
  are in [KNOWN-ISSUES](../src-skathi/KNOWN-ISSUES.md) 25 and 28.

### EDR on macOS

- The headroom ramps when EDR content appears: nothing for the first 110–160 ms, then 1.0 to 6.11 in 1.3 s. It is
  held for about 15 s after the last EDR layer goes.
- `NSScreen`'s EDR values change only while the process handles AppKit events, and differ between processes.
- `wantsExtendedDynamicRangeContent` is deprecated in the macOS 26 SDK in favor of `preferredDynamicRange`.

### What other players do with HDR

Version 1 on macOS maps HDR to SDR; on Windows it goes out as HDR10 to a 1000-nit target, as bare mpv does. IINA
passes PQ through (8.9 × SDR white on the same clip, against 3.29 for version 2's layer). Media Player, MPC-HC and
VLC hand HDR10 to the display untouched. What is right for this player is not decided.

## Frame pacing

### The recipe

- **`video-sync=display-resample` with `display-fps-override`** set to the display's rate and set again when the
  display changes. Windows does this; macOS still plays with `video-sync=audio`.
- **One turn of the render loop per refresh**, started so that the present lands near the middle of it: half a
  refresh minus the running render time after the vblank.
- **Ask mpv what the turn needs.** A repeat of the same frame is not drawn, except while mpv blends frames, when
  every repeat is a new blend.
- **`report_swap` once per turn, on the render thread, a skipped repeat included.** Called from the frame-event
  callback it throttled mpv to 30–39 Hz on macOS and to 60–180 renders a second on Windows.
- **Keep turning while the window is hidden.** With nothing reporting swaps mpv runs ahead: a 30 s clip ended in
  under 2 s.

### The display-sync analysis

`vo_libmpv` has no vsync timestamps. In display-resample mpv counts each `report_swap` as one refresh, so **a
refresh the producer misses is invisible to it**: the frame stays one refresh longer, and mpv corrects it later
through the sound, by at most 0.125 %. At 24 fps on a 120 Hz Mac the video ran at 0.9983–0.9989 of its speed with
the correction at its limit. With frame blending the weights are then computed for the wrong moment.

- mpv answers a report in 12–18 µs, so its turnaround is not the cause. The refreshes were lost to stalls: 8–61 ms
  inside the render call and 10–23 ms in the wait for the fence, on a Mac that was in use. An idle Mac was not
  measured.
- **The fix**: report as soon as `mpv_render_context_render` returns, before the fence and the present, and let a
  turn start up to 3 ms late instead of losing its refresh. On Windows it is `src/windows/vsync_pace.rs`: lost
  refreshes in 30 s went from 5 and 7 to 3 and 4, at 240 Hz with a 23.976p film. On macOS it did not reach its
  target (0.21–0.44 % lost before, 0.09–0.92 % after).
- **`audio-delay` from a running median** of `shown_at` minus the swap report works as well as a fixed value and
  follows a change of the path by itself: it chose 46–48 ms on macOS and left −0.5 to +5.8 ms. Light and sound
  were never measured with instruments.

### Measuring cadence

Capture the screen at every refresh, read the frame number out of the picture, and count **the share of source
frames held for exactly the intended number of refreshes** (5 at 24 fps on 120 Hz). Leave out transitions beside
missing capture rows. On Windows use Desktop Duplication, on macOS ScreenCaptureKit with a minimum interval of
1/240 s. mpv's own counters are not a substitute: they do not see a refresh the producer missed. Good runs here
held 95–99 %.

### From the command to the screen on macOS

With the display link a present reaches the screen after about 33 ms, a native `CAMetalLayer` application
included: the link aims five refreshes ahead, and `preferredFrameLatency = 1` does not change that. Skathi's
`lowLatencySurface` (the measurement routes only) takes a drawable at once after a pause and brought it to 9.3 ms,
with the same cadence while playing.

## A lighter render set in the port

**Recommended, not decided, and not applied in the code.** `profile=fast`'s keys, `dither=fruit`,
`linear-downscaling=yes`, `correct-downscaling=yes`, `hwdec-threads=1`, with `hdr-compute-peak=no` kept, against
mpv's defaults (medians of three launches a cell):

| On `<sk-layer>` | macOS, memory | Windows, GPU memory |
|---|---|---|
| 1080p, screen-sized | less in every run (790–851 MiB against 867–920) | −65 MiB |
| 2160p SDR | −104 | −64 |
| 2160p PQ / HDR10 | −134 | −112 |
| Mini player, 2160p PQ / HDR10 | −135 | −112 |

GPU time falls by 0.4–6.3 points on macOS and 0.1–0.5 on Windows; no frame was dropped by it.

- **Keep `dscale` at hermite.** `profile=fast` makes it bilinear, which leaves ghost rings in the Windows mini
  player on a 4K zone plate (SSIM 0.862 against 0.934). The set with hermite was not measured. On macOS the ranking
  was the other way round; why is not known.
- **`correct-downscaling` stays.** Without it a 4K picture in the mini player is moiré on both systems.
- **`hwdec-threads=1` carries most of the HDR saving and costs decoding speed**: 4K HEVC Main10 went from 512 to
  450 frames a second on Windows.
- **`libplacebo-opts=force_low_bit_depth_fbos` is rejected**: it bands on both systems.
- **Send the resolved keys one by one**, skipping what `isUserConfKey` reports, and apart from the viewer's own
  lines. `profile=fast` itself would override a viewer's `scale=`, and one refused line drops all of theirs.
- **Never switch the set while a film plays**: it held the picture for 117–217 ms in the mini player.
- **Upscaling gets softer on Windows** (0.997 to 0.945 on a zone plate), and an unset `cscale` follows `scale`.
- **The upscaler's memory stays after it is turned off**: on Windows 383 of its 419 MiB, on macOS 500–630 MiB. That
  it stays until the video output is made again is *inferred*.
- Version 1 gains more from the same set: [v1-backports.md](v1-backports.md), item 1.

Open: the owner's verdict on the crops of real content from macOS, and real content on Windows.

## What the render API makes possible

A second libmpv core in the same process, with a render context of its own and no window. Previews, posters and
the exact frame under a resting cursor are built on it: ROADMAP-v2, V2-12. What it buys over a decoder of our own
is playback's color by construction (Dolby Vision included), hardware decoding for the exact frame, and pictures
for network sources.

- The preview core must never take the decoder playback needs: some GPUs limit how many sessions run at once.
- The start screen never opens a network source to make a picture: that is a request every time the list is shown.

## Memory and the runtime

- **After its first present to a `CAMetalLayer` a process peaks about 190 MiB higher for about a second.** That is
  the system's, in a bare program too: measure after it.
- Windows counts textures that are not shared in the process's private bytes, one to one, beside GPU memory.
- **AOT on Windows only with `SK_AOT_MEMORY_PROFILE=compact`**: the default took 367–378 MiB more.
- AOT without the JIT measured better on every figure on macOS (idle 71 against 90 MiB). It was not tried in a
  signed `.app` with the hardened runtime. Under AOT an assignment to `console` throws.
- Both versions of the player are 3–4 times bare mpv in memory and CPU on Windows (665 against 211 MiB private at
  1080p). How much of it is the runtime, the interface or the storyboard is not isolated.
- mpv holds seven 8 MiB blocks more in version 2 on macOS than in a bare player; not explained.

## Traps when measuring

- **The Windows test machine's driver caps swap chains at 224 presents a second**: on a 240 Hz display one frame in
  15 is lost at one present per refresh. That is the driver, not the player.
- ScreenCaptureKit draws a gray "shared" pill over the traffic lights of a window it captures.
- A warm thumbnail cache hides about 45 MiB.
- macOS counts the page as hidden after about 23 minutes without input.
- `SK_WINDOW_FOCUS=never` gives no focus and blur events.
- A screenshot taken right after a seek can show the previous picture for more than 400 ms: wait for the
  `Presented` event of the frame.

## Other findings about mpv

- **An option mpv refuses hangs version 1 at its start on macOS** (seen with `gpu-api=opengl` in `mpv.conf`): the
  deadlock is in the wrapper's error path, since plain libmpv does not hang.
- **`gpu-api=opengl` with the automatic context crashes mpv on Windows**: `libEGL.dll` is not shipped.
  `gpu-context=win` and `dxinterop` work.
- libmpv refuses `vo=help` and its kind. Read the lists from `option-info/<name>/choices`.

## Still open

Not checked, as far as this document and KNOWN-ISSUES know:

- **HDR**: what the player should do with PQ on each system ("What other players do with HDR"); an SDR to HDR
  switch of the display while a film plays on Windows; a real SDR desktop there (the 8-bit path was measured only
  forced on an HDR one).
- **The layer on Windows**: the live resize against the page after skathi `beab4bb5`; virtual desktops and the
  taskbar thumbnail.
- **`NextDrawable`** under load and in small windows.
- **The Vulkan path**: a copy that sometimes reads the picture three frames back, after mpv's ready signal (the
  offscreen harness's `delay` case: 8 of 60 runs unlocked, 13 of 60 locked; the lock is not the cause). A run
  without the gate and one with the copy on mpv's queue would tell MoltenVK from the harness. Device loss and the
  queue-lock callbacks are untested.
- **24 fps sound on macOS**: whether the stalls happen on an idle Mac, and PR #18845's newer drift controller.
- **Sound against picture**, with instruments, on both systems.
- **Other hardware**: AMD and Intel GPUs, Windows 10, older macOS, several displays, variable refresh, a display
  above the driver's cap.
- **AOT** in a signed macOS bundle.
- **The official container build of libmpv against ours**: the same options, color and decoding.
