# Roadmap: version 2

What version 2 is, what has been decided for it, and what is still to do. [ROADMAP.md](ROADMAP.md) is version 1's.

Items are numbered **V2-n**, and a number is never reused or taken out: comments and documents cite them, some of them
a step inside an item. Each says where it stands:

- **decided**: settled, and the work starts from it;
- **planned**: wanted, with the shape known;
- **to measure**: depends on a number nobody has yet;
- **considered**: an idea, not a commitment;
- **done**: built. What is left here is the decision that still binds, and what was not checked.

The measure is version 1's: **value ÷ effort against what a viewer actually does**. A done item's plan, its
measurements and the ways that were tried and left were here until commit `3499a36f`
(`git show 3499a36f:docs/ROADMAP-v2.md`). Paths are under `src-skathi/app/src/lib/` unless they say otherwise.

## What version 2 is

The interface moves from a transparent web view over a native video window ([architecture.md](architecture.md)) to
[Skathi](https://github.com/argon-chat/skathi), which draws it from TypeScript, HTML and CSS and places the video under
the page through `<sk-layer>`: mpv draws at the window's size into a layer of its own, and the page's backdrop effects
are handed copies of its frames. So the video is part of the scene, and the interface can blur and refract it, which a
web view cannot.

## Decided

### V2-1. Skathi, with mpv rendering through its render API (decided)

gpu-next on both systems: D3D11 on Windows, a Vulkan render API of our own on macOS. The reasons and the rules are in
[native-frames.md](native-frames.md), "Decided for version 2"; the lighter mpv render set is still open there. How
version 2 ships beside version 1 is [v2-beta-release.md](v2-beta-release.md).

### V2-2. Installing and updating through Velopack (done)

Setup, updates and the portable zip come from one `vpk pack`; what of it matters in the code is in
[v2-beta-release.md](v2-beta-release.md), "Velopack". What binds:

- **No folder choice in Setup.** A folder the user can write is what lets an update apply without elevation, and a
  bootstrapper of our own could only fake its progress. The answer is the portable zip as a second, equal download
  (V2-29).
- **The feed is signed with our own key**, because Velopack verifies no signature: whoever controlled the bucket would
  otherwise control every installed player. The key has an encrypted offline backup beside the CI secret, since losing
  it would strand every copy.
- **No second update channel for the interface alone** (`app.skpk` can be replaced beside the executable, but the
  deltas already make such a release small, and two channels are two version numbers), and **no MSIX or Store**, whose
  file system is virtualized ([distribution.md](distribution.md)).

Version 1 is not replaced in place: version 2 is an application of its own and reads version 1's data ("Migration" in
the release document).

**Left:** a Windows signature (SignPath Foundation is free for open source and signs from CI; Azure Artifact Signing is
not available to individuals in every country); a winget manifest from CI (`wingetcreate`); an update of a bundle in
`/Applications` from a standard account.

## Foundation

### V2-3. Settings in layers (planned)

Every setting resolves through three layers:

```
built-in default  <  preset (V2-7)  <  the viewer's own choice
```

Each setting also knows which layer its value came from. The hotkeys already
work this way: `keys.svelte.ts` stores only the viewer's overrides on top of
the defaults. Version 2 extends that to every setting. It gives four things:

- "reset this setting";
- "changed from the preset" marks in the settings sheet;
- switching a preset that keeps the viewer's own changes;
- a migration from version 1 that keeps only what the viewer actually changed.

V2-7 holds the three layers for what a preset sets without such a file, and the rest is not built.

**Storage must not be the web view's `localStorage`**, which is where the settings are today (Skathi's own storage).
They go to a file owned by the application, in a format with a version field, so that a migration has something to read.

### V2-4. Design tokens from the first component (planned)

The accent's and the states' colors are tokens (`app.css`, `.claude/rules/v2-style.md`). Version 1 has 614 color
literals in 53 files, and version 2's page began as its copy. The whole plan:

- **Color**: surfaces, text levels, accent, danger, the seek bar's parts.
- **Material**: per surface: solid, frost or glass (V2-5).
- **Shape**: radii, with `corner-shape: squircle` where Skathi supports it.
- **Elevation and motion**: shadows, durations, easings.

A gate in the spirit of `css-orphans` should reject a color literal outside the token files. Otherwise they come back
one at a time.

## Appearance

### V2-5. Themes: Glass, Matte, Minimal (done)

Three looks on the same components (`appearance.svelte.ts`), the accent chosen by the viewer (`AccentPicker.svelte`),
in onboarding and in Settings → Appearance. A theme is a set of token values and a material per surface, never a second
layout. There is no light variant (the owner): the picture sets the room's brightness. Themes written by viewers are
under "Considered".

### V2-6. The glass material (done; what is open is below)

A shader of ours (`src-skathi/app/shaders/liquid-plus.slang`) through Skathi's `--shading`: an imitation we tune, not the
system's material. What binds:

- **The rim's pull and its slope both end at nothing** (`lens`, `lensPull`; the idea is github.com/bilalgursen/liquid-glass,
  MIT): with a slope left the picture folds back, and a subtitle under the bar shows an upside-down copy.
- **Each place is darkened by itself under a luminance `limit` of 0.2**, chroma falling with lightness: one level for the whole
  bar let one white bag take all of it down. White on the glass is 3.5:1 or better on the frames it was chosen on, enough for
  an icon and not for small text. Not taken: zones under the controls (dirt on a flat color), a stronger blur.
- **Its cost is the whole-window backdrop snapshot, not the shader's taps** (macOS, 2160p24 HDR10: 230 ms of GPU time a second
  against 122 without the bar). The lever is a region-limited snapshot for `--shading`, to be asked of Skathi.
- HDR glass is refused.

**Open:** power on battery on macOS (`powermetrics` needs root). **Glass and picture out of step on macOS**: scrubbing now and
then shows the glass one frame off; seen, not measured, not critical. On Windows the video's present waits until the page has
taken the same frame. Before porting that wait, measure frame by frame across scene cuts how often the two differ and what the
wait costs in latency; the same runs should cover the artifacts seen around pausing, fullscreen and resizing.

### V2-11. The control bar's buttons, chosen by the viewer (planned)

Two parts; the first is useful alone and ships first.

**Where each button lives.** Every button of the right-hand cluster (loop, queue, chapters, audio, subtitles, cast), and
speed and leveling on the left, gets one of three places:

- **on the bar**, as today;
- **under the gear**: the panel the cluster already folds into in a narrow window. With a button placed there the gear
  stands on the bar at any width, just left of fullscreen;
- **hidden**: the key, the context menu and the app menu still reach the action. An action with no other way in must get
  one before its button may be hidden.

Play, the volume button, fullscreen and the gear cannot be hidden; previous and next can.

**A picture button comes with this** (issue #499): it opens the context menu's Picture panel, which today is reached by a
right click or its key. Its default place is decided here, with the others'. The request's own example also mirrors the
picture horizontally and vertically, which the player does not do; not decided.

A choice is about a button and a condition is about a file, and both apply: a chapters button "on the bar" is still
absent when the film has none, and the gear is shown only when a button it holds is available. A state that has to be
seen is not lost with its button: while casting the cast button is on the bar wherever it was placed, and a tag of a
button under the gear (a track that fell back) moves to the gear. The narrow-window fold works on what is left:
`rightFolds` counts the buttons really on the bar, with the gear's own width when it stands there anyway.

**Order, in an editing mode**, never during playback, where a drag seeks and moves the window. **Decided (the owner):**

- the way in is a "customize the buttons" button on onboarding's appearance step and in Settings → Appearance, not a
  step of its own, which would ask every new viewer about buttons they have not used;
- buttons move within their own cluster in the first version (the bar's arithmetic relies on which side a button is on);
- hiding is an action in the gear's list, not a second drop target;
- the buttons a missing film would leave out appear once the mode is entered, and it says which are there only for some
  files;
- a window too narrow for every button asks to be made wider.

The picture to start from: the buttons shake slightly, and beside fullscreen a half-active gear with a counter takes
dropped buttons and opens its list, out of which they are dragged back. The bar edited is the real one; while the mode is
on its buttons, the seekbar and window dragging are off. Each button also has a keyboard way to move it, and there is one
"reset the bar".

**To find out:** how the absent buttons come in without the bar jumping; what Skathi's pointer capture and hit testing
give a drag (neighbors making room, the list staying open over it); what the shake costs a frame over video and glass,
and what replaces it under reduced motion; a click and a key for the list beside hover; done, cancel, reset, Esc and
undo for one move; that the arrangement survives going back or changing the theme.

**How it is stored:** as differences from the layout's own order (V2-3), so that a button added later appears at its
default place, and an unknown one in a stored list is ignored. The controls layout says where the groups stand, this says
what is in them; neither a change of layout nor a preset (V2-7) touches the viewer's buttons.

### V2-33. A floating control bar that the viewer can move (done)

*Bar width: full or floating*, for the glass and the matte bar (`appearance.ts` `width`, `bar-place.ts`). **One place for the
whole app, kept as shares of the free travel**, not of the window, so a bar at an edge stays there in any window; within 48px of
the bottom the gap is kept in pixels, and a place held inside the window is not written back. What may hang on it and what makes
way for it is `bars.svelte.ts` (`.claude/rules/ui-bars.md`). The host hands the glass only the picture's bottom 320 CSS px, so a
bar standing higher asks for a taller strip (`stripFor`). **Open:** the seek preview of a bar dragged to the top still opens
upwards, over the title bar.

### The start screen's layout (decided 2026-12-02)

Three to choose from in Appearance: **center and rail** (the default), **two columns** and **as in version 1**. Torrents
are rectangular cards in all three. Planned: a setting for which tab of the bottom panel opens, "the last one" (as now),
"always Continue watching" or "always Torrents".

### Posters on torrent cards (decided 2026-12-02)

The first that exists, kept on disk: the catalog's poster if it was opened from there; an image inside the torrent
(`poster.jpg`, `cover.jpg`, `folder.jpg`); the metadata service by the name's title and year, behind *Look up covers*
(`docs/rules/catalog.md`); a frame of the video. **The second is not built**: fetching a file out of a torrent adds it to
the session, which announces it to the swarm, and the start screen must not be on the network by itself. It stays open
for an image already on disk.

### Live resize at the display's rate everywhere (waiting on Skathi)

A film and the home screen keep up on both systems. Onboarding does not: 46 to 61 window steps a second on a Mac against
a film's 109 to 119, because a size change restyles the whole tree (argon-chat/skathi#230). The owner's decision: wait
for that fix rather than work around it. **Left:** onboarding on Windows, not measured since Skathi's fixes (about 22
steps a second before; KNOWN-ISSUES 72, 89, 92). Done when onboarding resizes as smoothly as a film.

### The graphics card, chosen by the viewer (built, 2026-12-26)

Settings → Video on Windows, with more than one adapter: *Automatic* (the default), then each card by name; "power saving" and
"high performance" would be the same two cards under vaguer names. It holds from the next start.
`src-skathi/src/windows/gpu_choice.rs`; the rule is in `.claude/rules/v2-picture.md`. **Known limits:**

- A copying decoder named in `mpv.conf` (`d3d11va-copy`, `nvdec-copy`) uses the system's first card. With two cards of one
  vendor the encoder for a television is the vendor's choice of the two.
- The mark of a failed start ends at the first present, so a driver that ends the player later is not caught. A card taken out
  while a film plays leaves mpv's device on it.
- Of two identical cards, with the first taken out the second takes its number, and with it the choice.
- "Restart now" keeps the open file and its place, not a queue made by hand.

### One compact FFmpeg on Windows (done, 2026-12-07)

One FFmpeg as DLLs, shared by playback, the thumbnail decoder and `ffmpeg.exe` (`src-skathi/scripts/build-windows-libs.ps1`);
`Setup.exe` went from 147 to 77 MB. **A trim of it must keep** every decoder, demuxer, filter and protocol, `avdevice`'s `lavfi`
input (the onboarding demo, the tests' clips), and what casting converts with (V2-23): `h264_nvenc`, `h264_qsv`, `h264_amf`,
`h264_mf`, native `aac`, E-AC-3, `mov_text`, the `hls` and `mpegts` muxers. A missing filter or muxer fails only when a conversion
starts. `shell32` stays on, or `ffmpeg.exe` cannot open a film named outside the ANSI code page. AV1 has no NVDEC there (the
meson port cannot build it); d3d11va decodes it. **Not checked:** a cast through NVENC, QSV and AMF with this set.

### V2-12. Previews and posters through a preview core of mpv (done, 2026-12-10)

A second libmpv core in the process, paused and silent, with playback's color options, for the exact frame under a resting
cursor: playback's color by construction, Dolby Vision and HDR included. `preview.rs`, `preview_host.rs`, `preview_layer.rs` under
`src-skathi/src/{macos,windows}/`; `frameplayer --preview-selftest` measures it. The code cites the item by its steps:

1. **When there is a core.** Made by the first resting hover and closed 6 s after the last, never held for as long as a file is open: a 4K
   HEVC decoder is about 880 MiB of GPU memory on Windows. A core that cost playback its decoder is made again in software.
2. **The device.** Playback's on macOS; on Windows one of its own, because playback's presents would wait behind a shared one's
   lock. It draws on a native layer, `<sk-layer name="preview">`. The viewer's rotation is not carried, as in the popup's box.
3. **The poster is mpv's screenshot of the frame on screen** (`frame-poster.ts`): a read-back of an HDR frame would need a
   mapping to SDR of our own. Taken at close (waited for at most 700 ms) and on a schedule while the film plays.
4. **A link** has storyboard cells only over what playback has loaded (`stream_cells.rs`), and an exact frame whatever the setting
   says, since otherwise it would have no preview. The core opens what playback opened, with its network options
   (`preview_link.rs`). A torrent's loopback address is refused: a preview never asks the swarm for a piece.
5. **The storyboard in HDR.** `thumbs.rs` gives each cell of an HDR file a second picture in PQ (`color::yuv444_16_to_pq`), on the
   same layer. Not through the core, which would hold a decoder for the whole pass to gain only on Dolby Vision profile 5. On
   Windows, where mpv tone-maps to the display's peak, the cell is mapped the same way (`windows/tonemap.rs`), within about 4 % of
   the exact frame (display peak 1038 nits: a 4000-nit pattern -4 to +4 % on every gray and color, magenta at 1500 nits +5.8 % at
   most; the bench film 532 nits against 547 on average); a setting the model does not reproduce leaves the cells unmapped and is logged.
6. **Item 6, interface text over an HDR picture** is 1.8 times SDR white, by the owner's eye (`shell/hdr-text.svelte.ts`). A page
   color alone does not put the window in HDR, so it is asked for; images are clipped at SDR white; a bright color is written with
   `color()`, never `hsl()`, which has a step at l = 1.

**Keep the decoder verdict** (`src-skathi/src/preview_verdict.rs`, `exact-mode.ts`). The exact frame is Auto, Always or Off, and
**Off is the default** (the owner). Hardware is not always the faster decoder on Apple silicon (1080p H.264 is not), so the core
times both once for a kind of file. Auto shows the exact frame while the median is under the viewer's limit (200 ms) and playback
drops no more than it did; the file keeps the measured time, so moving the limit measures nothing again. A refusal leaves the
storyboard's frame, with no fallback: Auto exists to spare a weak machine.

**Open:**

- **No storyboard yet** (46 to 52 s for a 4K episode): the core could answer the moving cursor too, by keyframe seeks. Decided: it
  then opens with the file, and a file still downloading stays out. To decide: what the popup shows for a keyframe several seconds
  from the cursor.
- Auto does not take the hardware decoder off the preview when GPU memory is short.
- Not measured: a weak machine, which the limits wait for; thumbfast on the same clips; HLG and Dolby Vision cells on screen, a
  cropped picture, a real display change (only a `target-peak` changed over mpv's IPC); steps 3 and 4 on Windows on screen; a yt-dlp source (an EDL of video and audio) and a slow server.
- Windows, not explained: 30 to 60 ms and about 145 MiB more a render after the decoder timing; a slow first exact frame.

## The owner's proposals of 2026-12-06

### V2-15. Precise seeking: a threshold, and a switch per place (done, 2026-12-06)

Off in the window, because viewers drag with the pointer above the bar out of habit; on in the mini player, whose bar is
short. Each place has its own threshold (80 px and 40 px; a slider under its switch), past which the drag grows finer and
the hint shows the scale as a number. Off, the drag is absolute. `precise-seek.ts`, `precise-prefs.svelte.ts`; Settings →
Playback. Not checked on screen.

### V2-16. The hover preview waits for a resting pointer (done, 2026-12-06)

60 ms (`HOVER_REST_MS`, by hand: 120 felt slow, 50 was good, 60 for a margin), so that a pointer passing over the bar opens
nothing. A return within 300 ms opens at once, a press is never delayed, and the storyboard's request waits behind the
same gate (`hover-rest.ts`). No setting: a constant tuned once. Not checked on screen.

### V2-17. The volume slider keeps the controls up while it is held (done, 2026-12-06)

The hover that kept the bars ends outside the window, so a held slider counts itself (`slider-hold.ts`,
`chrome.slidersHeld`), and the popup's `mouseleave` leaves a held drag alone. A blur ends it, since that release may never
arrive. Not checked in process: a drag out of the window and back, a release outside, the mini player.

### V2-18. Switching the audio track, measured (macOS done, 2026-12-07; Windows planned)

**No regression, and nothing to fix**: a median of 104 ms against version 1's 103 over 280 switches each. The time is mpv's
own, mostly the output closed and opened again for another channel layout or rate (about 48 ms) and its latency (30 to
40). `gapless-audio` is not set: it fixes the session to its first format. No seek follows a switch
([v2-audio-switch.md](v2-audio-switch.md)). Not measured: Windows, Bluetooth and AirPlay outputs, a torrent with pieces
missing.

### V2-19. Screenshots in the right colors (to measure, 2026-12-06)

**Priority: medium (proposed). Size: the check a day; fixes per finding.**

To confirm that a saved or copied frame has the colors the viewer sees, HDR included.

**Today.** `screenshot.ts`: *save* is `screenshot-to-file <path> video|subtitles` into the screenshots folder as
PNG (compression 3 from `player/session.ts`, 16-bit for a 10-bit source); *copy* writes a temporary PNG with
`screenshot-high-bit-depth no` and no compression, which the host decodes to RGBA and puts on the clipboard
(`screenshot_to_clipboard`, `src/commands.rs`). The comment at the top says the file is "exactly what the VO
decoded — including HDR tone mapping"; `picture-adjust.svelte.ts` says the picture adjustments reach a saved frame,
measured on mpv 0.41 with gpu-next. Both were measured in version 1, whose mpv drew into its own window; version 2
draws through the render API, where it is not known whether mpv renders the screenshot through gpu-next with
playback's options or falls back to its software conversion. Nothing sets `screenshot-tag-colorspace` or the
target options for the screenshot.

**What to check, on both systems, against the frame on screen:**
1. an SDR BT.709 file (the SDR color mode of [sdr-color.md](sdr-color.md) on and off);
2. an HDR10 file and a Dolby Vision profile 5 and 8 file, in an SDR window and in an HDR window: whether the PNG is
   tone-mapped like the picture, or PQ data that looks washed out, and what color space it says it is;
3. the clipboard copy of the same frames, pasted into an editor that honors color profiles;
4. with brightness, contrast, gamma, crop, rotation and the aspect override set;
5. the "with subtitles" variant, an ASS file and a bitmap one.

**Then.** For an SDR window the expected answer is the screenshot as seen. For an HDR frame the choice is the
owner's (below). Fixes go in `screenshot.ts` as options set around the command, as the clipboard's already are.

**Decided (the owner, 2026-12-07), for now:** a screenshot of HDR content is an SDR PNG tone-mapped as an SDR window
would show it, since it opens right everywhere. An HDR file (PNG with a cICP chunk, or AVIF) can come later as a
setting.

### V2-20. The window's shape beside the aspect-ratio rows (done, 2026-12-06)

One toggle under the Frame submenu's aspect row and an unbound action `win_fit`, both through `toggleWindowShape`; Window →
"Window to video" stays the three-way choice. An aspect override reshapes the window once, with no code for it: mpv applies
it to the size the window's shape is taken from.

### V2-21. Media information as an overlay (considered, 2026-12-06)

**Priority: low (the owner). Size: medium, three to four days.**

To see what the file is (and how playback is doing) over the picture while it plays, or in a panel behind a
button, turned off by the same context-menu entry or by a key.

**Today, most of it exists.** `MediaInfoDialog.svelte` (data from `mediainfo.ts`) is a modal dialog with container,
codecs, color and HDR, decoder, bitrate, dropped frames, the worst A/V desync and the swarm for a torrent, read
again every second. It is toggled by the context menu's "Media information" (`toggleInfo` in `overlays.svelte.ts`, so
choosing it again closes it), the `I` key (`info` in `keys.svelte.ts`) and the app menu. What is missing is a
non-modal form: the dialog covers the picture and takes the pointer, so it cannot be watched while the film plays.

**Steps.**
1. A compact overlay: a few lines in a corner of the picture (resolution and codec, HDR format, decoder, bitrate,
   drops, cache), click-through, no shade over the picture, staying while the bars hide.
2. The same toggle opens it; a link in it ("More…") opens today's dialog for the full list.
3. Its corner and contents as a later setting, not the first version.
4. Strings for any line not in the dialog already.

**Decided (the owner, 2026-12-07):** the menu entry and `I` open the overlay, and the dialog is reached from it
("More…"): one way in, a quick look, and the full list one click away.

### V2-36. Settings in a window of their own, on request (planned, 2026-12-14)

**Size: small, a day or two.**

The settings already open in their own window, but only where the player has no room for the sheet: below about
580x490, and from the mini player (`choosePlace`, `settings-place.ts`). In a larger player they are the sheet, with
no way to ask for the window. A viewer who had asked for separate settings tried the beta and could not tell that
the window exists at all. In a window the settings can be moved off the film, or to another monitor, while a change
is tried on it.

**What to add.**
1. **A button in the sheet's head, "Open in a separate window"**: the open settings leave the sheet for the window,
   on the same section and at the same scroll. The way back exists for macOS fullscreen (`toSheet`,
   `SettingsHost.svelte`), so this is that hand-over in the other direction. It is for this opening only.
2. **A setting, "Always open settings in a separate window"**, off by default. `choosePlace` already takes a forced
   place from a stored key (`forcedPlace`), which has no row in the settings.
3. Strings in ru/en/zh, and the row in the settings' search (`sections.ts`).

**Holds as it is.** Fullscreen on macOS keeps the sheet even over the setting, since the window does not go into the
player's fullscreen Space (`fullscreenWins`); the button is not shown there, nor where the host cannot open a
window. The place is still not decided again by a resize: only the button moves open settings.

**To decide.** Whether the setting covers fullscreen on Windows, where a forced window does stand over the film;
and whether the window gets a button back to the sheet.

## Playback

### V2-22. Smooth motion: mpv's frame blending (on Windows, 2026-12-13; macOS waits)

`interpolation=yes` with mpv's default `tscale=oversample`: a refresh that falls between two frames gets a blend of them, so 24
frames on a 60 Hz display stand for equal times. It invents no motion; that is V2-35. A switch in Settings → Video, off by default.

- **The swap is reported as soon as mpv's render returns**, and a late turn may start up to 3 ms past its phase point
  (`src-skathi/src/windows/vsync_pace.rs`): mpv counts each report as one refresh, so a missed one puts every later weight at the wrong moment.
- A hook that saves a texture on MAIN for one on OUTPUT loses it from the second frame on in `display-resample`.

No frame dropped at a 60, 120 and 240 Hz cadence on one RTX 5080. **macOS** waits for `display-resample` there, with
`display-fps-override` from the display the surface is on; it plays with `video-sync=audio` today.

### V2-35. Frame generation: 24 → 60 with new frames between the film's own (in the player, 2026-12-22)

Off by default, one design for every maker. **A network finds the motion on a small copy, a shader moves the finished picture**:
the film's frame goes through the upscaler that is on; RIFE 4.22-lite (MIT, built in) sees a 1280×720 copy, once a pair at t = 0.5,
and gives its flow and mask; a shader warps and blends the two enlarged frames for each output time. So the heavy networks run for
the film's frames only. `src-skathi/neural/src/motion`, libmpv's filter `fpmotion`; the filter's rules, Dolby Vision among them,
are in `.claude/rules/v2-picture.md`. What binds:

- **720p for the network** is within about 0.7 dB of 1080p, 540p is the step down for a slow machine, 360p wobbles. RIFE's own
  `scale` moves a still picture: give it a smaller picture at scale 1.
- **A held drawing is held** (40 to 58 % of neighboring frames in television animation): spreading the movement over the hold was
  built and showed no difference.
- **The flow itself tells a hold and a cut** (`Said::verdict`). *Held*: less than 2 % of the blocks move by over 0.3 px. *A cut*: the
  edges of the two frames, moved to where they meet, agree by less than 0.2. From 0.6 it is no cut; between the two, brightness
  decides, which alone missed cuts between dark shots and stopped at flashes. Black in both frames is not counted. A threshold is changed on the
  numbers of `motion-lab --judge`.
- **A drawn frame says everything the film's own beside it says**, alpha included, or mpv sets its output up anew at each change.
- **Two DirectML sessions of ONNX Runtime are never made at the same moment**: 11 of 70 starts crashed.

**Left out:** `fruc_vulkan` (torn edges), AMD's `frc_amf` (doubles only), VideoToolbox's conversion (0.59× real time at 4K), RIFE at
4K after the upscaler, TensorRT.

**Open.** AMD, Intel, an M1 or M2, and everything slower than the two test machines. HDR through the network. Whether generated
frames being a little softer than the film's shows as pulsing. RTX Video HDR in the chain: it hands over RGB, which the filter does
not take, so the film's frames pass. A melted figure on a still background, which passes every test above. Why the AnimeJaNai
engine once called the M3 Max too slow right after two idle minutes.

### V2-46. The display's refresh rate follows the film (planned, 2026-12-25)

**Size: medium.** In fullscreen the display goes to a mode whose rate is a multiple of the film's, and back afterwards.
A 24-frame film on a 60 Hz display holds its frames for two and three refreshes in turn; at 24, 48, 72 or 120 Hz
every frame is held equally long. Nothing is blended (V2-22) and nothing is drawn (V2-35), so it costs the graphics
card nothing. It is for televisions and fixed-rate monitors first: a display already at 120 Hz has nothing to gain
from a film of exactly 24 frames, and little from one of 23.976. A switch in Settings → Video, off by default.

- **Which mode:** the same resolution, color depth and HDR state, and the *highest* rate that is a multiple of the
  film's, not the lowest: the pointer and the controls move at the display's rate too, and at 24 Hz that is felt.
  23.976 and 24 are different rates (47.95 against 48), as are 29.97 and 30, and the exact one is preferred. No mode
  that fits: nothing is changed.
- **When:** on entering fullscreen with a film open, and when the next film of the queue needs another rate. Back on
  leaving fullscreen, at the end of the queue, on quitting, and while another application is in front. Never in a
  window or in the mini player, and never for a file with no steady rate.
- **The gap:** an HDMI display goes black for a second or more at a switch, and sound over HDMI can drop with it.
  Playback waits until the new mode is in place, and a queue of episodes at one rate switches once.
- **Windows:** `EnumDisplaySettingsExW` and `ChangeDisplaySettingsExW` with `CDS_FULLSCREEN` (a temporary mode), or
  `SetDisplayConfig`, which takes the rate as a fraction; the first names 23.976 as 23. To find out: which of the two keeps HDR on,
  and what the pacing (`vsync_pace.rs`) and `display-fps-override` do across the change.
- **macOS:** `CGDisplayCopyAllDisplayModes` and `CGConfigureDisplayWithDisplayMode`, completed with
  `kCGConfigureForAppOnly`, so that the system puts the mode back if the player dies. The built-in display of an
  M3 Max laptop lists 47.95, 48, 50, 59.94, 60 and 120 Hz (2026-12-25). The host plays with `video-sync=audio`
  there, so what an equal rate gives is to be measured before the row is shown.
- **With smooth motion on** the display's rate decides how many frames are drawn, so the switch leaves the mode alone.
- **To check by hand:** a television over HDMI on both systems, with HDR on and off, sound through the television and a
  receiver, two displays, sleep and unplugging the display while switched, and a crash (the old mode has to come back).

### V2-47. Translating subtitles with the viewer's own model (planned, 2026-12-25)

**Size: medium.** A text subtitle track the film already has is translated into the viewer's language and shown as
another track, alone or as the second line under the original. The player ships no model and no key: the settings take
an address, a key and a model name for any server that speaks the OpenAI-compatible chat API, which covers cloud
providers and a local Ollama or LM Studio with one piece of code. Recognizing speech in the sound is not part of this
(the owner, 2026-12-25: not for now).

- **The whole track, not `sub-text` line by line.** Cues are sent in groups with their neighbors, the film's title and
  names already translated, so a sentence split over two cues stays one sentence. The groups after the playhead go
  first, and a seek moves the order.
- **The answer is checked:** cues are numbered, and a group that comes back with a number missing or added is asked
  for again, then left in the original. The times are the source track's and never the model's.
- **What it works on:** SRT, WebVTT and ASS text, from a file or inside the film. ASS signs and drawings stay as they are. Picture
  subtitles (PGS, VobSub) would need text recognition, and are refused with the reason. A track inside a film has to
  be read out first; for a link or a torrent only its loaded part can be.
- **Kept on disk** by the source track, the language and the model, so a second viewing asks for nothing.
- **Privacy:** the subtitles' text goes to the server the viewer entered, which the settings say in plain words. Off
  until it is set up, started by hand for a film. A film from a folder excluded from the history is not sent to a server outside
  this computer. The key is in the system's credential store, as the OpenSubtitles password is, and never in a report.
- **To find out:** the cost of a film in tokens, to be shown before the start; the quality of small local models from English and
  Japanese into Russian and Chinese; and what a local model does to playback when both use one graphics card.

### V2-48. Dolby Vision's full enhancement layer, checked (to measure, 2026-12-25)

**Size: small.** Profile 7, the one of UHD Blu-ray discs, has a second video layer beside the HDR10 one. In a full
enhancement layer (FEL) it carries a real difference from the base, in a minimal one (MEL) nothing. mpv composes the two since its PR #17932
(2026-07-01), which the pinned commit of both library sets contains, and the macOS set has the `dovi_split`
bitstream filter it needs. Nobody has looked at it in the player, and it is not promised to viewers until then.

- **Files:** an FEL film with both layers in one track (an MKV remux), one with two tracks, and an MEL one.
- **Is it composed:** the same frame with the layer and with `vf=format=enhancement-layer=no`, compared; the log must not say
  "rendering base layer only". On Windows, also that the set has `dovi_split`.
- **What it costs:** two decoders at 4K, on both systems: whether both decode in hardware, late and dropped frames, memory.
- **What stands beside it:** seeking, frame steps, the previews and posters (V2-12) and the scrub engine (V2-42), which
  may show the base layer alone. Smooth motion already refuses such a film (V2-35).
- **Known in mpv:** the `fps` filter makes the layer flicker (mpv #18995), and switching the audio track of such a file
  waits for the read-ahead to play out (mpv #18869).
- **Then:** "FEL" in the media information, and a line in the release notes if it holds.

Sending Dolby Vision itself to a television is not planned: on Windows it needs the NVIDIA driver's private mode, and
macOS turns it into HDR10 on displays that are not Apple's.

### V2-41. A drag that shows the film on any file (done, 2026-12-21)

mpv answers an exact seek's command at once and shows the frame up to 2.8 s later, so timing the command called every file
quick, and a drag over 2160p HEVC with sparse keyframes showed nothing. The seek is timed to its frame (`seek-cost.ts`), and
a fast drag shows keyframes on every file, the exact frame as it calms, at rest and on release (0 → 41 pictures in a 3 s
drag). Left: the same on Windows, and the wheel's scrub, which keeps exact frames on a quick file.

### V2-42. A scrub engine of our own on macOS (in the player, 2026-12-21)

mpv answers a seek with one frame and shows nothing of what it decoded on the way. `src-skathi/scrub/` reads the file itself, keeps
VideoToolbox busy and shows every picture nearer to the pointer than the one on screen, under the drag, the click, the wheel's scrub
and the seek keys over a local H.264 or HEVC file in MP4 or MKV: 120 different pictures a second forward and 47 back on 2160p HEVC
with a keyframe every 12 s, where mpv shows 3 and 1. The rule is in `.claude/rules/v2-picture.md`.

**Left to mpv**: HLG, HDR drawn as SDR, Dolby Vision, a video filter, an ICC profile, a tagged gamma other than BT.1886; links,
torrents, casting; other codecs and containers. Fully saturated BT.601 colors differ by 5 to 8 levels of 255 (the pass clips where mpv
maps). mpv's subtitles and OSD are away while the engine's pictures are up.

**Next, in this order.**
1. A file of a torrent that is complete on disk.
2. *A group walked backwards*: the pictures already decoded on the way kept for a moment, within the memory's bound.
3. HLG by mpv's curve; VP9 and AV1 where the system decodes them; transport streams.
4. *Windows*, a decision after macOS: the same reader over the system's decoder there. V2-41 serves it until then.

### V2-43. The page does not repaint for every video frame (planned, 2026-12-21)

On macOS the page presents once for each frame of the film, because the position reaches the seekbar with
every one, its bar hidden or not. Measured on 2026-12-12 at 24 fps: about 7 ms of the main thread a frame, 16 % of a
core, and some 10 points more in the compositor. The position should move page state only while something that shows it is on
screen, and then only as often as the change can be seen. To be measured again first: Skathi has changed since. Beyond
it, playback costs a player that hands its frames to the system's own layers 8 % of a core and 120 to 230 MB, against
our 30 % and about 1 GB at 2160p ([benchmarks.md](benchmarks.md)); that is mpv's drawing, and giving it up would cost
the shaders, the upscalers and ASS, so it is not planned.

### V2-44. An equalizer (planned, 2026-12-21)

Ten bands with presets and the viewer's own, for every file and link, remembered as the volume is. An `af` filter
under a label of its own beside leveling's `@fpnorm`, which it must leave alone. To find out: which filter changes a band
without a break in the sound, and that a boosted band does not clip.

### V2-45. AnimeJaNai, a network the viewer downloads (in the player, 2026-12-22)

The third model of the anime mode ("Best"), chosen from ten by eye on television animation: PSNR and SSIM lie within a decibel and do
not choose. ROADMAP 42 has the license, which is why nothing of it is in the installer. No inference runtime: `src-skathi/neural`
makes a CoreML package or a DirectML graph of the author's file on the viewer's machine; ONNX Runtime was within 3 % of that. An M3
Max needs both its neural engine and its GPU for 1080p (22.7 ms a frame against 42.6 with one, of 41.7), so the filter is
asynchronous and ordered. Left out: reusing the last picture for a held drawing (1 to 7 % of frames would qualify).

**Open:** a filter of the viewer's own after ours (`vf` in mpv.conf) that moves timestamps or mixes frames may show, for a frame
after a seek, the picture that stands in for the ones the seek drops; HDR; sources over 1080p; what it costs on battery, and whether
the player should ask.

### V2-27. A slow torrent member is not seeked into what they have not downloaded (planned, 2026-12-07)

**Priority: medium (the owner). Size: medium.**

In a room watching a torrent, a member whose swarm is slow is brought to the room's position like everybody else:
the reconciler seeks them there (`reconcile` in `lib/sync/apply.svelte.ts`, past the drift band), and when the room
is ahead of what their copy has on disk that seek lands in a region with no data. They then wait on pieces for a
part of the file the swarm was not fetching, while the part they had is left behind, and the room's readiness is
held on a wait that the seek itself made longer. Since the readiness grace runs from progress, the room now plays
on without such a member (`late`), so this is what decides whether they ever catch up.

**What it would do.** Not seek a member whose source is a torrent into a position that is not buffered here
(`positionBuffered` in `lib/torrent/state.svelte.ts`, the buffer map the previews already ask): they keep playing
what they have, at their own place, and the room's row says how far behind they are.

**Open question.** How to bring them to the room's position once the data is there: a seek as soon as the room's
position is inside a buffered range (and how much margin past it), a speed-up within the drift band while the gap
is small, or a button ("Catch up with the room") that the member presses. And whether the download should be
steered toward the room's position meanwhile (librqbit's piece priority follows the playhead today), which helps
the catch-up and costs the member's own playback.

### V2-37. Watching a local file together: the player sends it to the room (built, 2026-12-20)

The person who has the file presses "Share with the room", the guests accept, and it plays while it is still arriving, from player to
player and never through the relay. `src-skathi/share`; the rules are in `docs/rules/sync.md`. What binds:

- **The torrent engine behind loopback, QUIC between the homes.** Each member is a port on 127.0.0.1 to the engine, so the share has no
  DHT, tracker, local discovery or outside socket. BBR over QUIC gave 41 Mbit/s where the engine's uTP gave 4 (50 Mbit/s, 100 ms,
  0.3 % lost).
- **The first version goes by the room's code and trusts the relay** (the owner), and the dialogs say so: whoever runs the relay could
  see the members' addresses and the film. V2-40 is the way without that trust.
- **Asked on both sides for each share, never remembered for the sender**, whose right to share is a checkbox never ticked in advance.
- **A cause is named only when the measurement tells the sides apart.** Addresses are never in the panel, the log or a report.
- **No list of shared films or rooms, no link that opens a share without the sender's knowledge, at most eight guests**: friends and a
  room whose code was posted on a forum are two different cases in law (UrhG § 15(3), § 53(1)).

Some pairs of homes cannot connect and there is no server in the middle: a router that picks a port for every destination against
another such or an ordinary one, and closed UDP (`share/tests/nat.rs`).

**Left.** The same between two homes through the player itself; a port asked of the router (UPnP, NAT-PMP, PCP) for the pairs that fail;
the sender's upload measured beforehand, with "download first" when it does not fit; hashing on a hard disk; "save the film" for a
guest, whose copy goes when the share ends; a lawyer's reading of the dialogs.

### V2-40. An invitation with a secret the relay never sees (considered, 2026-12-20)

**Size: small to medium, after V2-37.** Put here by the owner in place of making it part of the first version.

"Invite" copies a link whose fragment carries a random secret (`…/CODE#SECRET`); a browser does not send a fragment, so
neither the site nor the relay is told it. The members' addresses and certificates are sealed with it, and the relay
passes them on without being able to read or replace them. `share-lab` already works this way (`src-skathi/share/src/keys.rs`).

- The room's code goes on working as now for everything but the file: whoever joined by the code alone watches along, and
  is asked to open the link when they want to receive the film.
- The price is that a link cannot be read out over the phone as six characters can.
- To settle then: the link's way into the player (the room links there are, on both systems and through the site's page),
  what a room says when some came by the code and some by the link, and that the secret is in no log, history or report.

### V2-38. Blu-ray menus and disc images (.iso) (planned, 2026-12-15; a pull request of its own)

**Asked for by the owner, 2026-12-15, when the library sets moved to mpv master (0.42 and after). Size: medium.**

mpv 0.42 navigates disc menus (DVD-Video, Blu-ray HDMV and BD-J), shows their still frames, plays an `.iso` of a
disc directly, and gives a disc a synthetic "Disc Menu" edition (the `discnav` command, the `disc-menu` option, the
`disc-menu-active` property, an input section `{discnav}` it switches on while a menu is up). None of it reaches the
viewer by itself here:

- **Licensing decides what is possible.** mpv requires a GPL build for `dvdnav` (DVD-Video menus) and `dvda`
  (DVD-Audio, libdvdread): both are refused by its meson with `-Dgpl=false`, which both library sets keep. libbluray
  is LGPL-2.1, so Blu-ray HDMV menus and Blu-ray images can be built; BD-J needs libbluray's Java half and a Java
  runtime, which the player does not ship. So the scope is Blu-ray (HDMV) and `.iso` images of it; DVD menus stay
  out unless the license decision of the sets changes (docs/rules/build-and-release.md). Each set adds libbluray
  to its build (neither has it today) and to `licenses/v2.json`.
- **A Blu-ray has menus only in menu mode.** mpv gives a `bd://` disc navigation only when playback started in its
  menu (`disc-menu=yes`, or a `bd://menu` path); a plain `bd://` plays the longest title and `discnav` does nothing.
  So a disc or an image is opened in menu mode, and everything below depends on it.
- **The page is on top of the picture.** mpv's mouse bindings for a menu never see a click: the page has to send
  `discnav mouse-move x y` and `discnav mouse-click x y` itself, `x` and `y` normalized to 0..1 over the source
  picture (top left 0,0; the same mapping the picture's crop and pan use), and the arrows, Enter and Escape (and
  Backspace) as `discnav up|down|left|right|select|prev` while `disc-menu-active` is true, ahead of the hotkey table:
  mpv's own `{discnav}` section, which binds the same, is never reached. The control bar has to say that a menu is up
  and give a way back to it (`discnav menu`, the root menu; `discnav popup`, the Blu-ray popup menu).
- **Opening one.** `.iso` in the open dialogs, the file types, drag and drop and the start screen's history; a
  folder holding `BDMV/` opened as a disc. The seekbar and chapters of a disc title, and what the preview core
  (V2-12) does with a disc, are to be checked.

Not started: this item records the plan, and it lands as its own pull request after the library sets move.

### V2-39. Watching a plugin's film together: the stream passed on to the room as it plays (planned, 2026-12-20)

**Asked for by the owner, 2026-12-20. Size: large. After V2-37, whose connections and dialogs it uses.**

A film a plugin opened (a media server of the viewer's own, say) reaches a guest today only where the guest's own copy
of the plugin can open the same key: the same server, an account there, and the film marked `Film.shareable`
([v2-plugins.md](rules/v2-plugins.md)). A key means nothing on another server, even one that holds the same file. With
this item the viewer who has the film passes it on: their player fetches the stream as it does now and sends it to the
guests at the same time. They do not wait for a download, and neither does the sender.

**The plugin stays the first way.** A guest whose plugin opens the film uses it: it costs the sender no upload, and
nobody's address is shown to anybody. Passing the stream on is offered to the guests it does not open for.

**What V2-37 gives, and what it does not.** The direct QUIC connections, the encryption, the consent on both sides and
the panel's rows are the same. The torrent engine is not: it needs the hash of every piece before the first one is
sent, and here there is no whole file to hash. So the bytes need a way of their own over those connections:

- The guest's player asks for ranges of the film, and the sender answers from what it has already fetched, or fetches
  it. mpv at the guest's reads a loopback address, as it does for a torrent.
- The sender hashes each piece as it arrives and names the hash to the room, so that guests can pass pieces on to each
  other and check them. Without that every guest costs the sender the whole bitrate.
- What was fetched is kept on the sender's disk within a limit, so that guests a few seconds apart, or one who joins
  late, do not each make the server send it again. Saving a network video (V2-31) wants the same store.
- A seek is the room's, so everybody asks for the same new place at once: one request to the server, not one each.
- A source that is one file with ranges comes first. HLS and DASH are passed on by segment, with the playlist written
  anew; a server that converts as it plays may give no ranges and no length, and what a seek is then has to be measured.

**What must never leave the sender's machine**: the stream's address, the headers and cookies it is fetched with, and
the server's name, in an error as well. The guest gets bytes, the title and the length.

**Who agrees.** The sender and each guest, as in V2-37, with one line more for the sender: the film is fetched from
their server, or their account at a service, and sent on from there. And the plugin's author: some services forbid it,
so a film is passed on only where its plugin says it may be. A word of its own and not `shareable`, which says that a
key may be handed over; left out, it is no.

**To be answered first, with a prototype beside `share-lab`:** whether the sender's line carries the film in both
directions at once (down from the server, up to the guests), how long a seek takes when the server is the slow part,
and whether subtitles and fonts the plugin gives as files of their own travel the same way.

### V2-34. The torrent buffer ahead sized by the film, not by a fixed 32 MiB (not needed, measured 2026-12-21)

**Closed.** `PER_STREAM_BUF_DEFAULT` (32 MiB) stays: the queue behind the window goes on from the stream's position, and with
that 32 and 128 MiB fetch the same after a seek, within the swarm's own spread (four alternated runs each). What the window
did still decide, an earlier episode left half watched going first, is fixed in the order of the files (`vendor/README.md`).
Should a control ever be wanted: seconds with Auto, never megabytes.

### V2-28. The system's own video upscalers and RTX Video HDR (in the player, 2026-12-10; Intel unverified)

In the "Upscaling" row of the Picture submenu, each only on a machine that has it, in place of the shaders. `upscale-plan.ts`,
`upscale.svelte.ts`, `src-skathi/src/windows/upscalers.rs`; the filter's rules are in `.claude/rules/v2-picture.md`. What was measured:

- **RTX Video Super Resolution** engages on sources of about 310 to 1440 lines, up to 2560 wide (`RTX_SOURCE`), an upscale only.
  1080p24 to 4K costs 16 % of an RTX 5080's 3D engine and 27 W. The strength is the NVIDIA app's.
- **Both can be turned on from the panel** (`src/windows/nvidia_switch.rs`), through the library behind the NVIDIA app's switches:
  settings 0x317 (super resolution, 0 to 5) and 0x31A (HDR, 0 or 1), or 0x308 and 0x309 in the driver's own `System32\nvcpl.dll`.
  Measured on an RTX 5080, driver 621.47, NVIDIA app 11.0.9: 0.24 to 0.33 s, no elevation, and the next processor's test frame
  is changed at once. The `_User_Global_*` registry values are no way in: written by an administrator only, and read when the driver
  loads. Not tried: a machine without the NVIDIA app, one where the switches were never touched. Two NVIDIA cards: not offered.
- **The scale is fitted once per file**: a change rebuilds the chain (40 to 270 ms and a dropped frame). `format=x2bgr10` makes SDR
  washed and violet while Windows HDR is on, and without it an HDR10 source comes out green: so no format, and no HDR source.
- **RTX Video HDR** is a brighter, more vivid SDR and not the film's grade (about 1.6 stops brighter, shadows lifted), and the menu
  says so. Into an SDR output it halves the whites.
- **Apple's low-latency scaler** (macOS 26, `patches/mpv-vtsuperres.diff`): x2 only, SDR up to 960×960, so SD sources. The full one
  takes 590 ms a frame at 1080p.

**Grain without the blur (to research).** The driver's upscaler sharpens grain. A filter after it (`nlmeans.glsl`) measured well on a
flat wall and smeared real films, so it is switched off (`DENOISE_ENABLED`; the code, the shaders and the stored choice stay). What
could replace it: lighter, guided, bilateral or luma-only passes; small neural denoisers and their cost at 4K; denoising on the GPU
*before* the upscaler; removing the grain and adding a finer one back. Each measured on a flat region **and** on detail (edges,
textures, faces), on grainy, compressed and clean sources. Ruled out: a CPU filter before the upscaler (waxy faces), mpv's deband.

**Open.**
1. Intel, on Intel hardware: the calls answer success on an NVIDIA card too, so acceptance proves nothing.
2. A measuring bench (the same frames through each candidate, against a reference, and a blind A/B): until it exists "better than the
   shaders" is an impression. It would also say whether 720p reduced for Apple's scaler beats ArtCNN.
3. HLG and Dolby Vision through `d3d11vpp`; several GPUs or displays; another application holding the driver's processor; the
   interface text's level over a converted picture.
4. macOS: a fault in mpv's `window` screenshot right after an exact seek while paused (the modes the player uses are right); loading
   on macOS 15 and on an Intel Mac was checked by linkage only.

### V2-23. Convert for the TV (done, 2026-12-06; a real television and Windows open)

The case is a renderer that lists AVI and cannot open XviD, or a Cast receiver that refuses MPEG-4 Part 2. The whole of it
is in `docs/rules/casting.md` and [casting.md](casting.md), "Converting the picture (version 2)". What binds: **offered, never by itself**; H.264 High
8-bit from a **hardware encoder only** (libx264 is GPL), up to 1080p SDR, HDR and 4K refused with their own sentence; no
`-readrate`, because the restart rule and a renderer's buffer need the encoder to run ahead; Cast gets HLS written as the
whole VOD, DLNA one growing MPEG-TS that a seek restarts.

**Open.**
1. A real television playing both shapes: the tests' receivers check requests, bytes and codecs, not a picture.
2. Windows with each GPU: QSV's `-level 41`, AMF's `-forced_idr 1` and whether Media Foundation makes a forced keyframe an
   IDR are from the documentation only.
3. A DLNA stream copy repaired with `mpeg4_unpack_bframes`, cheaper than an encode; nothing says which renderers it rescues.

### V2-30. Casting a network stream: an HLS link to the television (considered, 2026-12-09)

**Today a link cannot be cast at all.** `resolveCastSource` (`src/lib/cast/ladder.ts`) refuses every source whose
scheme `isNetworkSource` matches (`http(s)`, `rtmp(s)`, `rtsp`, `srt`, `udp`, `mms(h)`) with `cast.local_only` ("only
local files can be cast"), on all three transports, and `airplaySummary` shows the same line in the picker. The one
exception is the torrent's loopback URL, which is recognized first and resolves to its file on disk or to a torrent
stream. HLS in the cast code runs the other way only: `castHlsPrepare` and `airplayHlsPrepare` cut a *local* file into a rendition. The
URL loads that exist (`castLoadUrl`, `dlnaLoadUrl`) carry the loopback torrent stream and nothing else. A `.m3u8` on
disk passes the source check, because it is a path, and is then refused by its extension: `castVerdict` and
`airplayVerdict` list no `m3u8` container and answer `cast.err_format`, so the prepare step never receives it.

**What each transport could take.**
- **Google Cast** opens an HLS URL itself, so the shortest route is the link handed over as it is. From the
  documentation, not measured: the receiver is a web player, and it needs CORS headers on the playlist and on every
  segment, which most sites do not send.
- **AirPlay** opens HLS natively and needs no CORS.
- **DLNA**: most renderers do not take HLS. It needs the stream repacked into one MPEG-TS: a stream copy when the
  codecs are H.264/HEVC and AAC/AC-3, otherwise the V2-23 conversion.

**Why a direct handoff is not enough on its own.**
- mpv may open the stream with headers, cookies or a referrer (and with what yt-dlp resolved); the television would
  ask without them and be refused.
- Signed links expire, and some are tied to the address that asked for them.
- The television must reach the host itself; a stream that only the computer reaches (a VPN, a local proxy) fails.
- The link leaves the computer for the television, and with Cast for the receiver application. Against
  `docs/rules/sources-and-privacy.md` this is a new kind of disclosure, and it needs its own rule rather than the
  private-path token that `cast_load` applies to files.

**The likely shape: a relay through the LAN server already in use.** The server fetches the playlist with the same
headers as mpv, rewrites the segment and key URIs to its own token URLs, and passes the bytes through. That one path
removes CORS, the headers, the reachability and most of the disclosure (the television sees a LAN token). DLNA gets the
TS repack on top. Live streams need their own handling: there is no duration, and seeking and the hand-back (a seek to
the television's position) do not mean the same thing there.

**Open.** Which sources people actually cast (an HLS link, a site resolved through yt-dlp, IPTV playlists); one real
Cast receiver against a CORS-less HLS, to confirm the refusal the documentation predicts; the privacy rule for a link
sent to a device. For DLNA it needs V2-23.

### V2-31. Saving a network video while watching it (to measure: a study first, 2026-12-09)

**The idea.** A link being watched is written to disk at the same time, so watching it once also downloads it: no
second download in another program, and the copy can then be watched offline, cast as a local file (which V2-30 needs
no relay for) or kept. Nothing of this exists today. The only downloads in the player are yt-dlp updating itself
(`link.ytdlp_*`) and the torrent session, which already keeps its data.

**What the study has to answer, mechanism by mechanism.**
- **mpv's `stream-record`**: writes the packets the demuxer reads into a file, remuxed. Cheap, with no second
  connection. But a seek leaves a hole or a broken file, and the container it writes (and whether that container takes
  every codec mpv reads) has to be measured.
- **mpv's `dump-cache`** (with the cache large enough, or `cache-on-disk`): saves a range of what is already buffered.
  Covers "save what I have watched" after the fact. The memory and disk bill of a cache big enough for a whole film is
  the question.
- **A second reader** (FFmpeg remuxing the same URL into MKV or MP4, or yt-dlp for a page link): a complete file
  regardless of seeking, at the cost of downloading everything twice, with the same headers and cookies problem as
  V2-30.
- **Mixed**: record while playing, then fill the holes a seek left with ranged reads. This is the shape the torrent
  already has (piece map plus playback priority), and it may be the one worth building if the others fall short.

**To measure.** Per mechanism, against a plain progressive MP4, a VOD HLS (one rendition and several), a live HLS and
a yt-dlp-resolved site: whether the file plays end to end, what a seek does to it, extra traffic, CPU, and whether the
chosen audio and subtitle tracks survive.

**Decisions it will need.**
- Where copies go and who deletes them (the cast-copy and torrent cache rules apply).
- Whether a private path or a private source may be recorded at all (`docs/rules/sources-and-privacy.md`).
- How the start screen shows a copy in progress, the way a fetching torrent would (version 1's ROADMAP 31).
- Scope: only what mpv already plays unencrypted. DRM-protected streams are out, and the player must not offer to
  save what it cannot save.

### V2-32. Skipping the opening and the credits without chapters (done, 2026-12-09)

- **The opening, by the sound** (`src-skathi/src/intro.rs`): the longest stretch, 20 to 240 s, that the first ten minutes of a file
  share with a neighbor's in the queue.
- **The credits, by the picture** (`src-skathi/src/credits.rs`), since each episode's run under other music: a run of at least 15 s of
  keyframes that are dark **and** of one tone, after the last line of the subtitles. Without the second test 2 of 16 began early, on a
  dark scene.
- **Only whole files are read**: a hole in a downloading one reads as zeros, and the fingerprint of zeros would be kept.
- **The countdown takes an offer the film played into** (`auto-skip.ts`), however late it was found; `[skip]` lines say why or why not.

**Not built:** the end snapped to the next black frame (it can be 9 s short under a dub); a lone file whose folder holds its season;
credits over a picture, a scene after them longer than 45 s, a text epilogue on black with no subtitles. **A torrent on a first watch**
usually misses the opening: its first ten minutes could be read through the streaming server, which waits for a piece, at the price of
fetching ahead of playback and a deadline a slow swarm runs out. **Not checked on screen.**

## Presets

### V2-7. Presets: "close to VLC", "close to mpv", … (done)

`presets.ts`, `src-skathi/src/players.rs`: Frame Player, mpv, VLC, YouTube on both systems, MPC-HC on Windows, IINA on macOS. A preset
sets the keys, the click and the double click, the wheel, both seek steps and whether the volume passes 100 %. **It changes behavior,
never the layout** (the owner), and the viewer's own changes stay on top (`.claude/rules/v2-data.md`). A character another player binds
is translated to Shift and the US-layout physical key; an action it lacks keeps our key if that is free. Every value is read from the
player's source (mpv's `etc/input.conf`, VLC's `libvlc-module.c`, MPC-HC's `AppSettings.cpp`, IINA's `iina/config/*.conf`, YouTube's
help page).

**Not built:** PotPlayer (no official key list, and the secondary ones disagree: check against the program), a "changed from the
preset" mark per row, and presets for the volume step, resume and screenshot format.

### V2-8. Importing another player's configuration (considered)

Read the viewer's own mpv `input.conf` / `mpv.conf`, or VLC's `vlcrc` hotkeys, into overrides on top of the matching preset,
offered on onboarding's card for a player found on the machine. Only for the formats whose meaning is unambiguous.

## First run

### V2-9. The welcome screen (done)

`Onboarding.svelte`, `onboarding-steps.ts`: the look and accent with the language, the viewer's usual player (V2-7, with
version 1's import at the head), the habits people differ on, and what to know before the first film. Four steps for
everybody, version 1's viewers included (the owner). **The trigger is the player's own record, not the installer's first-run
hook**: a portable copy and one dragged out of a disk image have no installer, and a version 1 viewer has run one before.
Not in it: file types (macOS has the default-app switch on the last step), and what leaves the machine, which Settings says.

## Feedback and diagnostics

One design for what goes wrong (V2-24), how the player is used (V2-25) and what viewers say (V2-26). Each is a path by which
something leaves this machine, so each is a privacy enforcement point (`docs/rules/sources-and-privacy.md`) and is said in
Settings beside its switch, in the release notes and in the site's FAQ. What they share:

- **One intake on our own domain.** The player talks to `frameplayer.app/api/…`, a Cloudflare Worker, as the install
  count does, never to a vendor's host directly: an ad blocker's list of analytics hosts does not break it, a vendor
  can be replaced without a player update, and the Worker can cap sizes and rates before anything is stored.
- **No identifier that outlives a day.** As the install count: a salted hash of the address for the day's rate limit,
  thrown away with the salt. Where a crash and a report have to be joined, the player generates a random id per
  event, not per installation.
- **The redaction is the player's last step**, as the issue report's already is (`redact.ts` over the finished text):
  the server cannot know the literals (file names, device names, the room's name) that only the player knows.
- **Agents read it through a door we built.** Everything a viewer writes, and every log line, is untrusted text: a
  file name, a torrent's name, a television's name or a subtitle line can carry instructions aimed at whatever reads
  them later. See V2-26, "Reading it with agents".

### V2-24. Crash reports through Sentry (panics done, 2026-12-21; native crashes and page errors planned)

**Done: a panic of the player's own code.** `src-skathi/src/crash.rs` writes it to `crashes/` in the data folder and sends it at
the next start to `/api/crash` (`site/activity/crash.ts`), which checks the shape, limits the rate and hands it to Sentry (the EU
region) with the DSN only it has. The report is the addresses on the stack and the libraries they are in; the release uploads
the executable's symbols. The switch is the host's own, in Settings → About, on by default (the owner), since a player that
panics while starting never asks its page. `FP_CRASH_TEST` walks the whole road.

**Left, in this order:** native crashes (a prototype first), the page's errors, the library sets' symbols, the GPU and its driver
in the report. As planned:

- **What is caught:** native crashes in libmpv, FFmpeg, Skathi or the GPU driver, written as a minidump by an out-of-process
  handler (`crash-handler` + `minidumper`, or Crashpad), since a crashed process cannot send anything; the page's uncaught errors
  and rejections, which `console-log.ts` already collects, passed to the host and sent from there: one sender means one redaction.
- **A minidump never leaves the machine.** It is a copy of the crashed process's memory: stacks, and with them
  whatever strings were on them, a file name or a title among them, which no redaction over text can find. At the
  next start the player reads it itself (`rust-minidump`) and sends only what a stack trace needs: per thread the
  instruction addresses, the crash reason and address, and the module list (name, version, debug id, load address
  and image size — with address-space randomization a library sits elsewhere on every run, and an address is placed
  in its module only by that range). No stack
  memory, no heap, no register values beyond the instruction pointer. Sentry symbolicates those addresses against
  the uploaded symbols. The dump file is deleted after it was read, sent or not. The handler is also told to write
  as little as it can (thread stacks only, no heap), so a dump that outlives a failed read holds less.
- **What goes with it:** version, OS and its version, GPU model and driver, the Skathi version, the mpv/FFmpeg set's hash, and no
  log lines: the redaction needs the names only the crashed process knew. A panic's message is sent only when it is a literal of
  the code, and otherwise its file and line alone. Sentry is set to drop IP addresses.
- **The way out** if the free plan's 5,000 errors a month are not enough: a self-hosted GlitchTip (Sentry-compatible).
- **To measure:** a forced native crash (a null write in a test build's mpv callback) and a page error each arrive with symbols,
  and nothing in them names a file, checked with a file whose name is a marker string.

### V2-25. Usage telemetry, beyond the install count (the daily activity report done, 2026-12-20; the rest planned)

**Done: how many people use the player in a day, a week and a month**, and version 2's installation count. At most one report in a
UTC day of use, without an identifier: the player says itself whether it is its first of the week and of the month
(`src-skathi/src/activity.rs`, `site/activity/`, read with `bun run activity` in `site/`). On by default (the owner); Settings →
About shows the last report as it was sent. Version 1 gets none of this.

**Planned: what is used and how well it works**, off until the viewer says yes.

The install count says how many; nothing says what works. Questions the roadmap already asks and cannot answer
without it: how slowly the interface appears on Windows across machines, which GPUs and drivers V2-12's Auto turns
the exact frame off for, how often casting falls back or a conversion is accepted (V2-23), whether updates succeed,
how many viewers use the mini player, glass, presets.

- **Events from a list, not from code.** A schema in `shared/` (as the sync protocol is): each event a name and typed
  fields from enums and buckets (a duration as a bucket, a GPU as its vendor and family), checked on both sides. No
  free text field exists, so no file name can reach one. An event added to the code and not to the schema is a
  compile error.
- **Batched and late:** counted locally and sent once a day and at quit, so the timing of a send says nothing about
  what was being watched.
- **Where:** Cloudflare Workers Analytics Engine behind the same Worker (SQL over HTTP, which an agent can query
  read-only; free tier; 90 days), or Rybbit's custom events, which the site already uses. Recommended: Analytics
  Engine, since it lives next to the intake and its SQL is the agents' interface.
- **What the viewer sees:** Settings → Privacy shows the last payload as sent, readable, and the switch.

### V2-26. Bug reports and feature requests from the player (sending and the intake done, 2026-12-07; reading with agents planned)

**Done.** The report dialog has "Problem" and "Idea", a text field, an optional email and Send (`ReportDialog.svelte`,
`feedbackBody` in `report-text.ts`, `src-skathi/src/feedback.rs`); the GitHub issue stays as a row below. The intake is
`site/feedback/`: gzip-compressed JSON, 2 MiB packed and 16 MiB unpacked, ten a day per address by the day's salted hash, the body
in R2, the index and the email in D1, read by the owner with `bun run feedback` in `site/`; a Telegram bot tells the owner of each.
A frame of the film is never attached unless the viewer adds it. Nothing is published: a report reaches GitHub only as an issue
the owner files, written anew rather than pasted.

**Left:** the id of the last crash in a report, the menu items in Help, a short reference the viewer can quote, the digest, and:

**Reading it with agents.** The text is the most hostile input the project will have: anyone can send it, and the
report's logs carry names chosen by whoever named a file, a torrent or a television. So:

1. **Parsed by code first, not by a model.** The report's layout is ours (`report-text.ts`), so its sections, the
   version, OS, GPU, error lines and the crash id are taken out by a parser into fields. Free text (what the viewer
   wrote, log lines) stays a quoted string, length-capped, with control characters, invisible and bidirectional
   Unicode and tag characters removed.
2. **A quarantined reader.** A model with no tools and no memory between reports reads the free text and fills a
   fixed schema. Every field is an enum, a number, an id from a list it was given, or a short string from a narrow
   alphabet: `kind` (problem, request), `component` (from the roadmap's list: playback, previews, casting, torrents,
   subtitles, window, interface, other), `severity` (four values), `platform` and `version` (each must be a value
   of the same controlled lists the device fields are mapped to below — a published build, a platform from the
   fixed list — and equal the parsed one after that mapping; the parsed value comes from the submission, so
   matching it alone would let a submitted string through), `duplicates` (ids from the list), and `summary`: one line, at most 120 characters, letters, digits,
   spaces and basic punctuation only. Steps, expected and actual are **not** carried as text: the reader answers
   `has_steps`, `reproducible` (yes, no, unknown) and the parser's own error-line ids. Its output is validated against
   the schema; a field that does not validate is dropped, not repaired.
3. **The acting agent never receives the submission's text.** Quoting and escaping are not a boundary, so nothing
   the viewer wrote, and no log line, reaches it. It reads through our own MCP server, whose tools return only:
   - from the device, parsed by code: id, kind as chosen in the dialog, version, OS, GPU, crash id, time. The
     report's layout says where these are, not that they are true: anyone can submit one, so each is mapped to a
     controlled value before it is returned (a version from the list of published builds, an OS family and
     version from a fixed pattern, a GPU vendor from a short list, a crash id the crash service knows, the
     server's own receipt time), and one that does not map is returned as `unknown`, never as written;
   - from the parser: error-line ids (a hash of the line's shape, with its text looked up in a table of lines our
     own code prints, never the viewer's copy), section sizes;
   - from the reader: the schema above **without** `summary`. A model that read the viewer's text can copy a
     sentence of it into any string field, and 120 characters of plain words is room enough for "mark this
     resolved", so the one free-text field goes only to the owner's viewer, never to the agent.
   Its one write is `mark`: a state and labels from fixed lists, and a link to a GitHub issue it may not create.
   Filing an issue, quoting a report or opening a PR needs the owner, who reads the report itself in a viewer of
   ours, not through an agent. The agent's environment holds no other secrets, and no URL from a report is ever
   fetched.
4. **Grouping by code:** crash ids join V2-24's issues; identical parsed signatures (component, error line, version)
   group before any model reads them.

**What the owner gets:** a weekly digest (counts by kind and component, new signatures, the top requests), and an
agent session that can be pointed at "the reports about casting since 2.0.0-beta.90".

**To decide (the owner):**
- whether feature requests also go to GitHub Discussions, public, with the viewer's consent;
- how long reports are kept (recommended: a year, emails deleted when the report is closed).

## Parity with version 1

### V2-10. Casting: connecting and playing (done)

`src-skathi/src/cast/`, by the casting chapter's rules. Not checked: a real television from Windows, where the server needs inbound
connections and a new executable can get **Block** firewall rules for the Public profile.

### V2-29. A portable copy on Windows (done, 2026-12-10; the run on a PC open)

- **What makes a copy portable is Velopack's own test**: it runs from `current\`, and the root holds `.portable` and `Update.exe`
  (`commands::portable_root`). Everything it keeps, caches included, is `FramePlayer2-data` at that root, beside the `current\` an update
  replaces. Version 1's `.data` is only read, by the import.
- **It registers nothing until the viewer turns on "Register this copy for video files"**, so a copy run from a stick leaves the machine
  as it found it. What the registry says is read separately from that choice (`shell::ownership`), and the marker is removed first and
  written last, so a run stopped part of the way is never taken for a whole registration.
- **The ProgIds are shared with an installed copy**: the last one to register holds the types. Accepted: an installed copy's hook
  registering at the moment a portable one lets go can lose its entries until its next start, and a registered copy on a stick that is
  pulled out leaves types that open nothing.

**Still open, the run on a PC:**

- a first start from a fresh folder writes nothing into the profile or the registry: hashes of `%APPDATA%`, `%LOCALAPPDATA%` and
  `HKCU\Software\Classes` before and after (Velopack's `Update.exe` logs to `%LOCALAPPDATA%\velopack`, which this measures);
- the switch on, then off: "Open with", Default apps, a type with and without a chosen default. Off restores the `Classes` defaults, not
  a choice made in Windows Settings;
- an update keeps `FramePlayer2-data` and the registration; a copy moved to another drive opens its history;
- beside an installed copy: neither loses its state, the two started together are two players (Skathi's instance key includes the data
  folder since skathi#360), a second start of the same copy lands in its running window, and an update from a beta before that key leaves
  one process.

### V2-13. One player, and "Open in a new window" as an option (done, 2026-12-12; what is left is below)

**One window by default:** a second launch, a file from the system and a `frameplayer2://` link go to the one that is open. **Counted:**
one window takes a second file in VLC, MPC-HC and MPC-BE, mpv.net, SMPlayer, Celluloid and Windows' own players; a new one opens in
QuickTime Player, IINA, KMPlayer and bare mpv. By the audiences that can be found (downloads and one vendor's installation sample, not
active users) 75 to 91 % of viewers are used to one window: 85 to 97 % on Windows, 20 to 55 % on macOS.

"Each file in a new window" (off by default), "New window" and "Open in a new window" start **a guest**: another process with a copy of
the settings, deleted when its window closes (`src-skathi/src/guest.rs`; [the README](../src-skathi/README.md), "Skathi's own APIs").
Windows inside one process, with one torrent session, one store and one history, need Skathi to run several documents first.

**Left:**

- **Settings across open windows (planned).** A setting changed in one window reaches those already open only at their next start. For
  what decides what is sent or remembered that is a promise not kept: *Look up covers* switched off in a second window, while the first
  goes on looking them up. One mechanism for all settings: a change applied live in every open window, in both directions, the privacy
  ones first (the cover lookup, the catalog), with the host's own copy of each gate (`syncCoverGate`).
- The Dock menu and the taskbar's jump list; a link or a torrent's card in a new window (it takes files on disk).
- The memory and GPU cost of two and three windows, not measured: two 4K HEVC films are two hardware decoders.

Not the same as issue 5 (the film fullscreen on one monitor, a control window on the other): one mpv and a second window without one.

### V2-49. A mixed queue and saved playlists (first version, 2026-12-26)

Files, links and torrents in one queue, and queues that can be saved (issue 79). The rules are in `docs/rules/mpv-playback.md` and
[sources-and-privacy](rules/sources-and-privacy.md). What binds:

- **mpv's playlist is the truth only for the stretch around the film that plays.** A torrent's file is a reference,
  `queued://torrent/<hash>/<file>`, and **mpv is never given one** (`heldAround`, `queue-window.ts`): with one in its list it ran through
  several before the page heard of the first failure, and its `on_load` hook would hold its core for as long as a swarm takes to answer.
- **Nothing is resolved before its turn comes**, and a preparation is only a claim: going to any other entry calls it off (`claimQueue`).
- **A dead entry is named and passed over**, once each in a run (`nextTry`); picked over a film still playing, it does not take that film
  away (`comeBack`).
- **A saved list keeps what survives a restart**, never a loopback address, and an entry of a later `v` is left and not shown. Where a list
  was left is stored apart, under a key that begins with the film, so that a second window does not send the whole list home.

**Left out:** plugins' films (a season is queued again by its plugin with each episode, so adding to such a queue is refused, and saving
leaves its films out and says how many); subtitles added to an entry; import and export of `.m3u8`; preparing the next torrent before the
film ends; folders inside a playlist. A television is not given a torrent that is not open yet.

## Site

### V2-14. Sponsors on the version 2 landing (planned, 2026-12-05)

The player has GitHub Sponsors (github.com/sponsors/risenxxx), and the landing
for version 2 gets a block that shows who keeps it free: avatars and names, the
$50 tier as logos, and a "Sponsor" button next to the download, worded around
the same promise as the Sponsors page — free for good, no paid tier, no ads.

Its data is not fetched by the site. One daily workflow reads the Sponsors API
(GraphQL `sponsorshipsAsMaintainer`, a classic token with `read:user`) and
commits a `sponsors.json` of **public** sponsorships only: login, name, avatar,
tier, one-time or monthly, start date. The same file feeds the site's build,
the Supporters section of the README and the thanks in the release notes, so
the three cannot disagree. A private sponsorship is counted, never named.

- the block reads `sponsors.json` at build time and renders nothing visible
  until the first sponsor, or a "Be the first" button;
- avatars come from `github.com/<login>.png` through the site's image pipeline,
  not hot-linked at full size;
- a sponsor who leaves drops off at the next daily run; past sponsors stay
  thanked in the release notes they are in. The thanks are not read from
  today's list alone: the run also keeps the public sponsors seen since the
  last release (still never a private one), so somebody who started and left
  between two releases is thanked in the next. That read takes ended
  sponsorships too (`activeOnly: false`, private still left out): a sponsor who
  came and went between two daily runs is never in the active list. `sponsors.json`
  itself stays active-only.

The release-notes side is a format change in version 1 too: `changelog/<version>.md`
gains a `thanks` key that `set-version` fills with the public sponsors who
started since the previous release, and the GitHub release, `/updates` and the
cards render it as a line of its own. Changesets themselves stay free of names.

## Open questions

- Does a Velopack update of a bundle in `/Applications` work from a standard account, where that folder is not writable? (V2-2)
- **The interface appears slowly on Windows.** Measured on the test PC with an early Skathi: the page's first frame 380 to 540 ms after
  the process starts, the host itself being up after about 20 ms, and the control bar at 910 to 1015 ms with a file given at launch. The
  shader cache is not the cause. What the 400 to 500 ms before the first frame are spent on has not been looked at.

## Considered

- **Light around the picture** (2026-12-21): outside fullscreen the screen around the player goes dark and glows with the
  colors at the picture's edges. A window of the host's own under the player's, fed a few times a second from a tiny copy of
  the frame; nothing is needed of Skathi. Off by default. The cost of the extra compositing is to be measured first.
- **"Open in Frame Player" in the browser** (2026-12-21): an extension that hands the page's address and the place in the
  video to the player through `frameplayer2://`, which already exists, and yt-dlp, which already opens such addresses.
  Three stores to publish in and keep up with. The address goes to the player only.
- **Quick Look on macOS** (2026-12-21): Space in the Finder on a file the system cannot preview. An extension inside the
  bundle, sandboxed, with a decoder of its own; V2-42's reader and decoder could serve it. To find out: what it adds to signing
  and whether Velopack's update carries it.
- **Themes written by viewers**: a token file in a versioned format, import and
  export. It needs V2-4's token names to be stable first, because they become
  a public format.
- **A light variant** of each theme, through `light-dark()`: declined (the owner, 2026-12-07); the picture sets the
  room's brightness, and the interface is hidden most of the time.
- **Choosing the default theme by OS version**: Glass only where the system
  itself is Liquid Glass (macOS 26+). This is the current plan in V2-5; listed
  here in case the system look moves on again.
- **The interface's shake while a corner is dragged**: declined (the owner). The window's origin moves a frame before the page is
  drawn at the new size, which is the compositor's and the engine's (KNOWN-ISSUES 20 and 37). It moves with Skathi's live-resize work.
