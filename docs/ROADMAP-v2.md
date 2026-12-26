# Roadmap: version 2

What version 2 is, what has been decided for it, and the work it is meant to
carry. [ROADMAP.md](ROADMAP.md) remains the roadmap of the player that ships
today. This file covers the move to a native interface and the features that
only make sense once that move is made.

Items are numbered **V2-n**. The numbers are stable for the same reason as in
`ROADMAP.md`: comments and documents refer to them. Each item says where it
stands:

- **decided**: settled, and the work starts from it;
- **planned**: wanted, with the shape known;
- **to measure**: depends on a number nobody has yet;
- **considered**: an idea, not a commitment;
- **done**: built; what is left is checking it on screen, said in the item.

The measure is the same as for version 1: **value ÷ effort against what a
viewer actually does**. A theme or a glass panel earns its place by being what
a viewer looks at for hours, not by being on another player's feature list.

## What version 2 is

The interface moves from a transparent web view over a native video window
([architecture.md](architecture.md)) to [Skathi](https://github.com/argon-chat/skathi).
Skathi draws the interface itself from TypeScript, HTML and CSS, and places the
video under the page through its `<sk-layer>` element: mpv draws at the window's
size into a layer of its own, and the page's backdrop effects are handed copies
of its frames. `<sk-surface>`, a GPU texture given to the page, was the first
route and is kept only for measurements (`.claude/rules/v2-host.md`).

The video then stops being a hole in the page and becomes part of the scene.
Several limits of version 1 go away with that, including the one behind V2-5:
in version 1 the interface cannot blur or refract the video, because the web
view has nothing underneath it to read (see the comment on `.osd` in
`Osd.svelte`).

## Decided

### V2-1. Skathi, with mpv rendering into a shared texture (decided)

The renderer is gpu-next through the render API on both platforms: D3D11 on
Windows, and a Vulkan render API of our own on macOS. The reasons, the
measurements and the synchronization rules are in
[native-frames.md](native-frames.md), "Decided for version 2". This file does
not repeat them. Decided there since: on macOS the window takes its drawables
through `NextDrawable`. The picture reaches the screen through
Skathi's `<sk-layer>` (decided 2026-12-08, `.claude/rules/v2-host.md`); the
lighter mpv render set is still open there (recommended, not decided). How version 2 ships first,
as a beta beside version 1, is [v2-beta-release.md](v2-beta-release.md).

### V2-2. Installing and updating through Velopack (decided)

Velopack replaces the Tauri updater and the NSIS installer. Skathi leaves this
part to the application ("your exe is yours to package, sign and update", its
embedding guide), so leaving Tauri means rebuilding it in any case. V2-9
depends on Velopack only for a first-run signal, and does not rely even on that
(see there). Today's chain is in [distribution.md](distribution.md). What
follows was read in Velopack's source (November 2026) unless it says measured.

**What it retires.** `update.rs`, `pack-windows-update.ps1` and
`installer-hooks.nsh`, about 1 900 lines. With them go the rules that exist only
because of the in-place swap: the `*.fp-old` rename, "an update may not add a
path", and the NSIS fallback whose code never returns. Velopack replaces the
installation's `current/` directory as a whole and deals with locked files
itself. `webview2.rs` goes with Tauri, since Skathi draws with its own
renderer.

**What it gives.** Delta packages (up to 10 deltas by default before it falls
back to a full package), channels, an update downloaded in the background and
applied on exit or on "Restart", and a portable zip, built by the same
`vpk pack`, that updates itself. The Rust SDK (the `velopack` crate) is called
from our own `main`, which is where Skathi's embedding puts us anyway.

**What the installer looks like (Windows).** There is no wizard. `Setup.exe`
shows a borderless, topmost, DPI-aware window with our image, then starts the
player. The image is a PNG or an animated GIF; alpha is honored, so the window
can take the logo's shape. A 12 px progress bar in a color we choose runs
along its bottom edge. Without an image Setup falls back to a plain system
progress dialog, so the image is not optional. Whatever a wizard would ask
belongs to V2-9.

**No folder choice.** Setup installs to `%LocalAppData%\<id>` and has no
directory page. `--installto <dir>` (with `--silent`) exists only on the
command line, for scripted deployment. That is deliberate: a folder the user
can write is what lets updates apply without elevation. Version 1's NSIS wizard
has a directory page, so this is a loss for whoever used it. **The answer is
the portable zip as a second, equal download**, which is what "my own folder"
usually means (as a portable copy with its data beside it: V2-29). A bootstrapper of our
own with a folder picker was rejected:

- it is a second executable to sign and maintain;
- its progress could only be faked, because a silent Setup reports none;
- a folder outside the user's reach (`Program Files`) would break silent
  updates.

**macOS.** `vpk pack` puts `UpdateMac` inside `Contents/MacOS`, and Velopack
treats every `.app` as portable. A bundle dragged out of the disk image
therefore updates itself. The `dmgbuild` disk image stays the first download,
and Velopack's `.pkg` (skipped with `--noInst`) is not needed. A `.pkg` would
also need a Developer ID **Installer** certificate on top of the Application
one. For signing:

- `--signDisableDeep` signs only `UpdateMac` and the bundle. That fits today's
  chain, where `macos-sign.sh` signs the libraries first.
- Notarization goes through a `notarytool` keychain profile
  (`--notaryProfile`), so CI has to store the existing API key in a profile
  first.

Still to run: an update of a bundle in `/Applications` from a standard
(non-admin) account.

**The update key.** Velopack checks each downloaded package's size, then its
SHA-256 from the release feed, falling back to SHA-1 only when the feed has no
SHA-256 (`manager.rs` in the 1.2.161 crate). It fetches the feed over HTTPS and
verifies no signature.
Today's Tauri updater checks a minisign signature, so moving as-is is a step
down: whoever controls the bucket or the CDN would control every installed
player. Version 2 signs the feed with an ed25519 key and verifies it before
Velopack reads it. The private key is a CI secret **and** has an encrypted
offline backup. Today's key exists only as a CI secret, and losing it would
strand every installed player; version 2 does not repeat that. The same key
signs the version 1 beta offer and the beta's status file
([v2-beta-release.md](v2-beta-release.md)).

**Windows signing** is unchanged and still missing. Setup is unsigned, so
SmartScreen says "Unknown publisher" however good the splash looks. The
candidates:

- SignPath Foundation: free for open-source projects, signs from CI;
- Azure Artifact Signing: not available to individuals in every country.

`vpk pack` signs Setup, `Update.exe` and our binaries through a signing
command we give it.

**Moving version 1 installations.** The last Tauri release is a bridge. It runs
one staged, restartable cutover with a journal, described step by step in
[v2-beta-release.md](v2-beta-release.md), "The cutover". The order matters,
because version 1's uninstaller deletes `.portable`, can unregister the shell
handler, and removes `.data` when its "delete app data" box is set
(`installer-hooks.nsh`, `NSIS_HOOK_PREUNINSTALL`):

- preflight: classify the copy, validate the target, and download and verify
  (SHA-256 from signed metadata) both version 2 and version 1's own installer,
  for rollback;
- move `.data`, `.portable` and any user files out of the uninstaller's reach;
- retire NSIS **before** anything is installed in its place. A default
  installation goes to Velopack's `%LocalAppData%\FramePlayer`, and a copy in a
  folder the viewer chose goes to a sibling `FramePlayer` on the same drive,
  so NSIS's folder is never reused. A portable copy is reinstalled in its own
  folder, which is empty by then;
- install version 2 and put the moved files back;
- move the file associations only after version 2 has started and confirmed
  its data;
- settings move through V2-3's migration, run from Skathi's `prepare_data_dir`.

**Distribution.** A winget manifest from CI (`wingetcreate`). The Homebrew tap
stays as it is.

**Not done:**

- **A second update channel for the interface alone.** Skathi allows replacing
  `app.skpk` beside the executable, but Velopack's deltas already make an
  interface-only release small, and two channels would mean two version
  numbers.
- **MSIX and the Store**, for the reason in
  [distribution.md](distribution.md): a packaged application's file system is
  virtualized.

## Foundation

These carry no feature a viewer would name, but V2-5 to V2-9 are built on them.
They are cheapest done first, while there is little code to convert.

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

**Storage must not be the web view's `localStorage`.** That limit is already
the "Durable storage beyond the webview" item in `ROADMAP.md`, and Skathi
removes the reason it existed. Settings go to a file owned by the application,
in a format with a version field, so V2-9 and future migrations have something
to read.

### V2-4. Design tokens from the first component (planned)

Version 1 has **614 color literals in 53 files** and almost no custom
properties. A theme cannot be added to that without touching every surface. So
version 2 starts with tokens:

- **Color**: surfaces, text levels, accent, danger, the seek bar's parts.
- **Material**: per surface: solid, frost or glass (V2-5).
- **Shape**: radii, with `corner-shape: squircle` where Skathi supports it.
- **Elevation and motion**: shadows, durations, easings.

Skathi supports what this needs: `var()`, `@property`, `@media`,
`prefers-color-scheme` and `light-dark()`, all updating live. A gate in the
spirit of `css-orphans` should reject a color literal outside the token
files. Otherwise the 614 come back one at a time.

## Appearance

### V2-5. Themes: Classic and Glass (done)

**Where it stands (2026-12-09):** built. Three looks (Glass, Matte, Minimal, `appearance.svelte.ts`) on the same
components, the accent chosen by the viewer (`AccentPicker.svelte`), and the choice in onboarding (V2-9) and in
Settings → Appearance. What follows is the plan it was built from.

Two built-in themes on the same components. A theme is a set of token values
plus a material per surface. It is not a second layout.

- **Classic**: built as the theme named **Minimal** (`appearance.svelte.ts`: Glass, Matte, Minimal). The
  "refined Classic" of this plan is not a separate piece of work (the owner, 2026-12-07).
- **Glass**: Liquid Glass-style panels (V2-6). It is the macOS default
  **only if** V2-6's measurements allow it; Classic is the default everywhere
  else.
- **An accent color** chosen by the viewer, in both themes.

There is no light variant (the owner, 2026-12-07). Themes written by viewers are under "Considered".

### V2-6. The glass material (to measure)

What Skathi offers, read in its source (0.4.x, November 2026):

- **Frost through plain CSS.** `backdrop-filter: blur()` works; `saturate()`
  and the other filter functions do not. There are gradients, `box-shadow` with
  `inset`, and continuous corners. That is enough for a frosted panel.
- **Refraction through a shader.** Skathi's `--shading` property applies an
  effect written in Slang, compiled to Metal, HLSL and WGSL. An effect marked
  `[SkBackdrop]` can sample the backdrop anywhere in the window
  (`backdropAt(uv)`), and it gets the signed distance to the element's rounded
  rectangle, whose gradient is the rim's normal.
- **A working starting point.** Skathi's Showcase template has a `lens.slang`
  described as "liquid glass": refraction at the rim, slight magnification in
  the middle, chromatic dispersion, a specular highlight. Skathi's devtools
  tune it live.
- **The backdrop includes the video.** Under `<sk-layer>` the host hands
  Skathi copies of mpv's frames while a backdrop reads them, and Skathi writes
  them into the page before the panels (`src-skathi/KNOWN-ISSUES.md`, the glass
  bar's black flash, has the mechanism and its first-frame catch).
- **It is an imitation, not the system material.** Skathi has no
  `NSGlassEffectView`. Its only native window material on macOS is a
  behind-window `NSVisualEffectView`. How the glass behaves is ours to tune,
  not Apple's.

**The cost is the open question.** A frame with any backdrop effect is rendered
into an intermediate texture and copied to the drawable. A `--shading` backdrop
effect snapshots **the whole window**, not the region under the element. With
video underneath, that happens on every video frame while the panels are
shown, which can mean 4K at 120 Hz on a laptop. The controls hide during
playback and the glass then costs nothing, so the expensive case is exactly
the one a viewer is interacting with.

**Before Glass can be a default, measure** on both platforms, with a panel using
`lens.slang` over a playing video:

1. that the glass refracts the video at all;
2. GPU time per frame, panels shown against hidden;
3. cadence, by the method in [native-frames.md](native-frames.md), "Frame
   pacing", at 1080p24 and 2160p at the display's full refresh rate;
4. power on battery on macOS;
5. HDR content behind the glass. Backdrop values above 1.0 (scRGB or EDR)
   would make the glass glow, so the shader has to tone-map what it samples.

**Measured, 2026-12-09 (item 2's GPU side, macOS, Apple Silicon, on mains power):** the
process's GPU time (IORegistry's `accumulatedGPUTime` of its Metal clients, over 15 s of playback,
three runs, medians) with the glass bar held shown against hidden: 1080p24 201 against 100 ms of GPU
per second, 2160p24 HDR10 230 against 122. `liquid-plus` now declares `[SkQuality]` and reads fewer
taps below the full tier (`FPUI_GLASS_QUALITY` fixes one for a run): reduced 186 and 222, minimal 186
and 220 — under a sixth of what the bar adds, and inside the runs' spread (single runs ranged 177–240).
Most of the bar's cost is therefore the whole-window backdrop snapshot, not the shader's taps; the
region-limited snapshot asked of Skathi below is the lever. Power on battery (4.) is still not
measured: it needs `powermetrics`, which needs root, on a machine off its charger.

**Decision rule:** if cadence with the panels shown matches cadence without
them, Glass is the default on macOS 26 and later. Otherwise the default is
frost, and Glass stays an option.

**The rim's shape (2026-12-14).** Until then the pull at the rim started with a slope of its own, so the
picture folded back along a line 14 px in: lines broke at an angle and a subtitle line under the bar showed
an upside-down copy along its edge. It is now a quarter-round bezel (`lens`, `lensPull` in `liquid-plus`):
the pull and its slope both end at nothing, and the direction follows corners at least as round as the
bezel is wide. The idea is from github.com/bilalgursen/liquid-glass (MIT); its legibility is a fixed tint
by the page's theme, which over a film is worse than the darkening here. The light on the rim can take the
color of the picture beside it (`rimTint`), a switch in Settings, off by default.

**How the glass darkens (2026-12-14).** Until then one level held for most of the bar, set by the brightest
of nine places under it: one white bag took the whole bar down, and flat bright anime looked worst. Chroma
was kept while lightness fell, and yellow turned to gold, so grass came out acid and a yellow shirt burnt
orange. Now each place is brought under a luminance `limit` by itself (0.2, eased from half of it), chroma
falls with lightness and an out-of-gamut color goes toward its gray. White on the glass is then 3.5:1 or
better over the sixteen frames it was chosen on (5 to 6.5:1 on most of them before, and 2.7:1 on the worst):
above the 3:1 an icon needs, below the 4.5:1 small text does. Compared and not taken: denser zones under the
controls (they read as dirt on a flat color), a soft shadow round the controls over lighter glass (4.8:1
and up), a stronger blur.

**Ask Skathi** for a region-limited snapshot for `--shading` backdrop effects.
`backdrop-filter` already snapshots only the blurred rectangles plus the blur's
reach.

**Always:**

- the system's "Reduce transparency" (macOS) and "Transparency effects"
  (Windows) switch Glass and frost to solid;
- text on glass gets a tint driven by the backdrop's luminance, because a white
  label over a bright sky is unreadable whatever the refraction looks like.

**Open: glass and video out of step on macOS (to measure).** With the video
as an `<sk-layer>` and the glass sampling it, scrubbing on macOS still
occasionally shows the glass one frame off the picture under it; it was seen,
not measured, and is not critical. On Windows the video's present now waits
until the page has taken the same frame, and the same mismatch was not seen
there. Before porting that wait to macOS, measure it frame by frame while
scrubbing across scene cuts: how often the glass and the picture differ, by
how many frames, and what the wait would cost in latency during normal
playback. The same runs should cover the occasional artifacts seen in the
glass on macOS around pausing, fullscreen transitions and resizing, which
were seen but not yet captured.

### V2-11. The control bar's buttons, chosen by the viewer (planned)

Two parts. The first is useful on its own and ships first.

**Where each button lives.** Every button of the right-hand cluster (loop,
queue, chapters, audio, subtitles, cast), and speed and leveling on the left,
gets one of three places:

- **on the bar**, as today;
- **under the gear**: the panel the cluster already folds into in a narrow
  window. With at least one button placed there the gear stands on the bar at
  any width, where it stands today: just left of fullscreen;
- **hidden**: on neither. The key, the context menu and the app menu still reach
  the action; hiding a button never unbinds it. An action with no other way in
  must get one before its button may be hidden.

Play, the volume button, fullscreen and the gear itself cannot be hidden.
Previous and next can.

A choice is about a button and a condition is about a file, and both apply: a
chapters button "on the bar" is still absent when the film has none. The gear is
shown when a button it holds is available for this file, so it never opens onto
an empty panel. A state that has to be seen is not lost with its button: while
casting the cast button is on the bar wherever it was placed, and a tag of a
button under the gear (a track that fell back) moves to the gear.

The narrow-window fold stays and works on what is left: `rightFolds` counts the
buttons really on the bar, with the gear's own width when it is standing there
anyway. Folding adds to the gear's panel, in one order: the viewer's.

**Order (to try).** Drag and drop, in an editing mode (below) and never during
ordinary playback, where a drag seeks and moves the window. Buttons move within their cluster and between the left and the right
one; the same drag takes a button to the gear's tray or to the hidden tray, so
the two parts are one editor. Each button also has a keyboard way to move it,
and there is one "reset the bar". Before this is built: whether moving between
clusters survives each controls layout (centered, left, one row), because the
bar's arithmetic relies on which side a button is on. If it does not, order
within a cluster is enough. *Superseded for the first version by the owner's
decision below: within its own cluster only, and hiding from the gear's list,
not a hidden tray.*

**The editing mode, and its place in onboarding (to research).** The picture to
start from: the buttons begin to shake slightly, which says they can be dragged.
Beside fullscreen a half-active gear appears with a counter. Buttons are dropped
into it; pointing at it opens the list of what it holds, and they are dragged
back out of that list. The bar edited is the real one, since onboarding already
uses the real interface as its preview; while the mode is on, its buttons do
nothing else, and the seekbar and window dragging are off.

The way in is a **"customize the buttons" button** on the appearance step, which
enters the mode and returns to the same step; the Appearance tab in settings has
the same button, so the mode is the same one in both places. A step of its own in
onboarding (V2-9) was the other candidate and is not built: a step costs every new
viewer a decision about buttons they have not used yet, and the owner chose the
button over it (below), so no prototype of the step is needed.

**Decided (the owner, 2026-12-07), for when this is built — not now:** the way in is the "customize the buttons"
button on the appearance step, not a step of its own; hiding is an action in the gear's list, not a second drop
target; buttons move within their own cluster in the first version; a window too narrow for every button asks to be
made wider. Also to
find out:

- **every button must be there to be moved**: onboarding has no film, so queue,
  chapters and audio would be absent. **Decided:** the missing ones appear only
  once the mode is entered, by its button, and go again on the way out; the rest
  of onboarding shows the bar as it is. The mode says which of them appear only
  for some files. To find out: how they come in without the bar jumping;
- **where "hidden" goes**: the gear is one target, hiding needs a second one or
  an action in the gear's list;
- **the drag itself in Skathi**: what its pointer capture and hit testing give,
  neighbors making room, and the list staying open while a button is dragged
  out of it or over the gear;
- **the shake**: what it costs per frame over video and glass, and what replaces
  it under reduced motion (a static outline or a drag handle);
- **without a mouse**: opening the list by hover alone does not work from the
  keyboard or by touch, so a click and a key open it too;
- **a narrow window**: the mode needs room for every button; whether it stops
  folding, scrolls, or asks for a wider window;
- **the way out**: done, cancel, reset, what Esc does, and undo for one move;
- **after changing the layout or theme** in a later step, or going back: the
  arrangement stays.

**How it is stored.** Through V2-3, as differences from the layout's own order
and not as a full list, so that a button added by a later version appears at its
default place for a viewer who has rearranged the rest. An unknown button in a
stored list is ignored.

The controls layout, linked with the theme in onboarding, stays a separate
choice: it says where the groups stand, this says what is in them. Changing the
layout keeps the viewer's buttons. A preset (V2-7) does not touch either.

### V2-33. A floating control bar that the viewer can move (done, 2026-12-12; Windows and the hover preview of a bar dragged high open)

An option beside the bar's style, as IINA and Infuse have it: a panel of its
own width in the middle of the window instead of one across it, which the
viewer can drag. The owner's decisions of 2026-12-12, from a research page of
the other players and a mock (IINA's source: 460 pt wide, 67 high, 24 pt buttons,
its place kept as shares of the window; VLC 3's fullscreen panel: 480 by 84, its
frame kept in pixels; mpv's `box` layout: 550 units, not movable; Infuse: movable,
kept across launches since 8.5.10, no reset):

- **A choice of its own, "Bar width": full or floating**, for the glass and the
  matte bar; the classic bar has no panel to make narrower, so it is not offered
  there (`appearance.ts`, `width`). A floating bar is **compact** until the
  density is picked by hand.
- **Its measures:** 520 wide compact (560 with the times above the seekbar),
  never wider than the window less 16px a side; buttons 32x32 with 2px between
  them, glyphs 20, play 38 wide with its 28 glyph; about 72 high. A lighter bar
  than the one across the window, whose buttons are 42x36. Four buttons on the
  right before the rest fold under the gear.
- **Onboarding:** no new row. The density's switch becomes one row of three,
  "Regular / Compact / Floating", as tall as the switch where it fits on one line
  (English, Chinese); in Russian the three go under the label. The settings keep
  the width and the density apart.
- **Dragging:** by the bar's background (a press on a button, the seekbar or a
  menu is theirs), from 4px. One place for the whole app, window and fullscreen,
  kept across launches. Kept as shares of the **free travel**, not of the window,
  so a bar put against an edge stays there in any window; while it stands near
  the bottom (under 48px) its gap is kept in pixels. Held inside the window and
  under the title bar, and the held place is not written back. Snaps to the
  middle line and to the home gap (8px). A double click on the background or the
  context menu's "Put the bar back" returns it home. `bar-place.ts`.
- **What stands against it:** the skip button in the window's corner (over the bar where the bar takes it); the menus at
  its right edge, and under it when it stands high; the subtitles keep off
  the band it covers and may stand under it (`bar-clear.ts`); the end screen, the
  audio and cast screens and the room's panel make way for it only while it is in
  the window's lower 35 % (`bars.floor`). The glass's picture
  rectangle is written again at the drag's release, not per move.
- **The glass's strip.** The host hands the glass only the picture's bottom
  320 CSS px (backdrop.rs, both systems); a bar standing higher asks for a strip
  up to its top and the effect's reach (`glass_strip`, `stripFor`), the whole
  picture over a drag, and the strip's own height again for a bar across the
  window.
- **A tick at the guides.** Skathi's `appHaptics` alignment pattern as a guide
  takes hold (the middle line, the home gap), as IINA's bar gives one; a Force
  Touch trackpad on a Mac, a haptic touchpad or pen on Windows.

Run on Windows 2026-12-12 (150 %): the glass over a bar at the top shows the
picture playing and paused, the drag and its limits, the restart and the double
click hold; the Russian size row wraps there, so onboarding's Russian row of
`onboarding-size.ts` is its own; Skathi has no `grab` hand on Windows, so the bar
shows `move`. Open: the seek preview of a bar dragged to the top opens upwards
still (over the title bar).

### The start screen's layout (decided 2026-12-02)

The viewer chooses one of three in Appearance: **center and rail** (the
default: the name with its announcement badge and the ways in above, one panel
at the bottom with two tabs, Continue watching and Torrents), **two columns**
(recents as one rail, the name's column at the top) and **as in version 1**.
Torrents are rectangular cards in all three, with room for a poster.

Planned, not in the first version: a setting for which tab of the bottom panel
opens. The last one chosen is remembered from the start; the setting offers
"the last one", "always Continue watching" and "always Torrents".

### Posters on torrent cards (decided 2026-12-02)

A torrent card shows the first of these that exists, and keeps it on disk once
found:

1. the catalog's poster, when the torrent was opened from the catalog, fetched
   once at that moment;
2. an image inside the torrent itself (`poster.jpg`, `cover.jpg`, `folder.jpg`
   and the like), downloaded alone, with nothing sent anywhere;
3. a lookup of the title and year parsed from the torrent's name in the
   metadata service, once per torrent: only while the catalog is on, and behind
   a switch of its own beside the catalog's ("Look up posters for torrents"),
   whose hint says that the name is sent, as a catalog search sends it;
4. a frame of the video, then the film glyph.

Built with the torrents' port to version 2's host. Step 3 is built (2026-12-13)
as the cover lookup, for ordinary files as well as torrents, behind *Look up
covers* (`docs/rules/catalog.md`, the tenth enforcement point in
`docs/rules/sources-and-privacy.md`). Step 2 is not: a card on the home screen
comes from what is on disk with no session running, and reading a file out of
a torrent that is not fully downloaded means adding it to the session, which
announces it to the swarm — a network presence the start screen must not cause
on its own. It stays open for a torrent whose image file is already on disk.

### Live resize at the display's rate everywhere (waiting on Skathi, 2026-12-03)

Since beta.72 a live resize keeps up on both systems for a film and the home screen (macOS ~90-99 window steps a
second, Windows ~63 visible steps a second with a film). Onboarding is still slower (~22 steps a second on
Windows): what remains is Skathi's. A size change restyles the whole tree (argon-chat/skathi#230 and its
comment with the Windows numbers), the swap chain is resized on every step (#237), and offscreen targets are
re-created on every step (#238); the hovered-window query on macOS is #229. The owner's decision: wait for those
fixes rather than work around them, then move the pin and measure again (KNOWN-ISSUES 72 and 75 have the
harness and the numbers). Done when onboarding resizes as smoothly as a film. On a Mac at Skathi `06671c4e`
(KNOWN-ISSUES 89): 52-66 steps a second after two fixes of ours (no container query in the page, onboarding's
measuring copies away during a drag), against 28 before and a film's 115; the rest is the full restyle at every
step (#230). The pin `44b05b55` (2026-12-04) keeps the size-only shortcut when container rules are loaded but no
element is a query container (c83fdfb5) and restyles per element a style that sized a container unit by the viewport
(ebb10996), and on Windows keeps the page at its scale through a drag (entry 92's fix): to be measured again on both
systems. Measured on a Mac on the pin `9d8757e3` (2026-12-04, in process, a drag of an edge out and back, 3 s each):
a film 108.6-118.6 steps a second, the home screen 118.7-119.3, a pinch 102-103, onboarding 46-61; with
AudioScreen's container query back onboarding went 49-61 against 46-56 without it and the audio screen stayed at
the display's rate, so the query is back (KNOWN-ISSUES 89). Windows: not measured yet.

### The submenu aim as an option of Skathi's menu (done, 2026-12-04)

Skathi's context menu keeps the open submenu while the pointer rests on a neighboring row on its way there, and
that is its intended behavior (argon-chat/skathi#239: documented, tested, a different policy "can be evaluated as a
UX proposal"). The player wants the submenu to follow the row the pointer is on as soon as it stops heading for the
open one. It did so on its own side (`lib/menu-aim.ts`, answered through the engine's aim hook, KNOWN-ISSUES 87),
then ported that aim to Skathi as an option of `SkContextMenu` (argon-chat/skathi#252, `aim: "wedge" | "motion" |
"none"`, the wedge the default). **Done** with the pin `9d8757e3` (2026-12-04): the page's menu asks for `motion`
(`host/popup-menu.ts`) and `lib/menu-aim.ts` and its hook are gone; its test cases live on as Skathi's own
(`context_menu/aim.rs`). Measured in process on a Mac: the nine glides of entry 87 switch within 1 ms of the page's
own aim, sweeps with a submenu out run more moves with a lower frame time. Left, for Skathi: a flick off a trigger the
pointer rested on is still given to the row it crosses, because a move onto a new row reaches the menu twice at one
point (`mouseover`, then `mousemove`) and the second reads as a pointer that stopped (KNOWN-ISSUES 87); the page's own
aim did the same. The pin `44b05b55` brought two of the menu's other fixes, checked on screen in process on
2026-12-04 (KNOWN-ISSUES 87, 93): sibling submenus on macOS swap in one frame, never at the old size (#247), and a
submenu stands against the level's outer edge rather than its row (#249, argon-chat/skathi#243).

### The composition swap chain's scale through a live resize, in Skathi (planned, 2026-12-03)

Since the pin `06671c4e` a window resized by hand on Windows shows its page magnified and cut by the edge until the
release (KNOWN-ISSUES 92): Skathi's D3D12 renderer keeps swap-chain capacity and sets a smaller source size, and a
composition swap chain stretches that source over the whole buffer. The fix is two calls in Skathi's GPUI
(`SetMatrixTransform` with the inverse scale, the identity after an exact resize), measured against this player and
covered by Skathi's D3D12 live-resize test; branches are on the owner's forks of skathi and skathi-gpui. Merged as
argon-chat/skathi-gpui#11 (in Skathi master through #251, 2026-12-03). The pin is there since 2026-12-04
(`44b05b55`). Left: run the onboarding resize check of entry 92 again on the Windows PC.

### The graphics card, chosen by the viewer (built, 2026-12-26)

On a machine with two graphics cards (a laptop's integrated and discrete GPU, a desktop with the processor's graphics
turned on beside a card) Windows decides which one an application gets, and most people do not know where Windows
lets them change that. Skathi gives an embedder the choice since 0.15 (argon-chat/skathi#263) rather than the
`NvOptimusEnablement` / `AmdPowerXpressRequestHighPerformance` exports, which are fixed at link time and can only ask
for "high performance".

- **Where:** Settings → Video on Windows, a row "Graphics card", shown when there is more than one hardware adapter, or
  when the chosen one is away: *Automatic* (the default; Windows' choice), then each card by name. No *Power saving*
  and *High performance*: with two cards they are the same two cards under vaguer names. Under it, the card in use.
- **When:** at the next start; "Restart now" beside it, only where a restart would change the card, reopens the same
  file at the same place (the updater's snapshot, `relaunch.rs`).
- **How:** `src/windows/gpu_choice.rs`, whose head has the file, the mark of a failed start and what each does.
- **What follows the card:** the interface with its effects and WebGPU, mpv's rendering and its D3D11 decoding, the exact
  preview, the drivers' upscalers and the check for them, AnimeJaNai and smooth motion, the cover painted for a
  fullscreen change, and, for a chosen card only, the order the converter for television tries its encoders in. The
  storyboard decodes on the processor.
- **What does not:** a copying decoder named in `mpv.conf` (`d3d11va-copy`, `nvdec-copy`) makes a device of its own on
  the system's first card, inside mpv; its frames come through memory, so the picture is right. With two cards of one
  vendor the encoder is the vendor's own choice of the two.
- **Known limits:** the mark of a failed start ends at the first present, so a driver that ends the player later (as a
  file opens) is not caught. A card taken out while a film plays (an external one) leaves mpv's device on the lost
  card, as it did before there was a choice. Of two identical cards, with the first taken out the second takes its
  number, and a choice of the first is then a choice of the second. A restart keeps the open file and its place, not
  a queue made by hand.
- **A display on the other card** is Windows' business: the finished frames are copied across for scan-out, which costs
  a copy a frame, and the player's choice holds.
- macOS: Apple silicon has one GPU; nothing to show there.

### One compact FFmpeg on Windows (done, 2026-12-07)

**Where it stands (2026-12-09):** shipped in #105; the Windows releases take the set from CI and BtbN's build is
gone. The checks on real files and real GPUs listed at the end are the beta's, not this item's.

The Windows package is 148 MB against macOS's 61 MB, and most of the difference is FFmpeg shipped twice. In
2.0.0-beta.83's full package (328 MB unpacked):

| File | Unpacked | Packed |
|---|---|---|
| `FramePlayer2.exe` | 109 MB | 47 MB |
| `av*.dll`, `sw*.dll` (BtbN's LGPL shared build) | 160 MB, `avcodec` alone 89 MB | 67 MB |
| `libmpv-2.dll` (FFmpeg linked in statically) | 48 MB | 20 MB |

The DLLs serve the thumbnail decoder and `ffmpeg.exe` (casting: stream copy, E-AC-3 and `mov_text`, nothing else
encoded); playback uses the copy inside libmpv. macOS already has one FFmpeg, built by `build-macos-libs-v2.sh` and
shared by libmpv, the decoder and the tool.

- **The shape:** the Windows libmpv set (`src-skathi/patches/windows-libmpv.txt`) builds FFmpeg as shared DLLs from
  the same meson subproject and ships them beside `libmpv-2.dll`; the thumbnail decoder and `ffmpeg.exe` link those,
  and the BtbN SDK leaves the package. One FFmpeg, one configuration, one license notice.
- **Then trim it:** no `avdevice`, no encoders but E-AC-3 and `mov_text`, and whatever external libraries the set does
  not need — what playback needs decides, measured on real files, not guessed.
- **The trim must keep what casting converts with (V2-23):** the hardware H.264 encoders `h264_nvenc`, `h264_qsv`,
  `h264_amf` and `h264_mf` (with what each needs at run time: `ffnvcodec`, libvpl, AMF, Media Foundation), native
  `aac`, the `bwdif`, `scale`, `format` and `pan` filters, and the `hls` and `mpegts` muxers. Without an encoder the
  offer is replaced by "no hardware video encoder"; a missing filter or muxer fails only when a conversion starts.
- **To measure:** the package size before and after, and that the same files still play, give thumbnails
  and casts.
- **Not this:** the Rust side (`[profile.release]` is Skathi's size profile since 2026-12-06), which was the smaller
  lever.
- **Where it stands (2026-12-07):** `src-skathi/scripts/build-windows-libs.ps1` builds the set in CI
  (`.github/workflows/windows-libs-v2.yml`): mpv's Windows recipe with FFmpeg 8.1.2 as DLLs from the same meson
  subproject, `ffmpeg.exe` beside them, the SDK the thumbnail decoder compiles against; the release takes all of it
  from the set and BtbN's build is gone from it. Kept: `avdevice` with the `lavfi` input alone (the onboarding demo
  plays `av://lavfi:`, casting's tests and "Convert for the TV" make their test pictures with `-f lavfi`); encoders
  AAC, E-AC-3, AC-3, `mov_text`, WebVTT, text (SRT), PNG, MPEG-4 Part 2 and H.263, its base (mpv's screenshots
  and the tests' clips), `wrapped_avframe` and `pcm_s16le` (what `-f null` takes), and H.264 through NVENC, QSV, AMF and Media
  Foundation (to be measured with a real GPU); muxers MP4/MOV, HLS, MPEG-TS, WebVTT, SRT, Matroska, ADTS, LATM,
  S/PDIF (mpv's passthrough) and `null`; every decoder, demuxer, filter and protocol (playback decides those, and
  they were not measured on real files). Left out: liblzma (LZMA-compressed TIFF only), and AV1 through NVDEC — the
  meson port never checks for the type configure requires for it, so AV1 on an NVIDIA card is decoded through
  d3d11va, which `hwdec=auto-safe` tries first; H.264 and HEVC keep NVDEC. Two of the port's defaults are turned
  back on: `shell32` (without `CommandLineToArgvW` `ffmpeg.exe` read its arguments in the ANSI code page and a film
  named outside it did not open — the Rust casting test with a Cyrillic path caught it) and `nvdec`.
- **Sizes (CI, 2026-12-07):** the library folder (`lib-win` with what BtbN's build added to the package before) from
  209.1 MB to 47.5 MB unpacked and from 89.4 MB to 20.0 MB zipped: `avcodec` 89.5 → 15.5 MB, `libmpv-2.dll`
  47.9 → 20.3 MB (one FFmpeg, linked rather than inside it), `avfilter` 30.6 → 4.6 MB, `avformat` 19.0 → 3.1 MB,
  `swscale` 12.4 → 1.1 MB, `avdevice` 4.7 → 0.03 MB. The package, the same build packed
  twice with `vpk` (the workflow's last step): the install folder 317.3 → 155.8 MB, the full `.nupkg` 139.6 →
  70.2 MB, `Setup.exe` 146.8 → 77.4 MB.
- **Left for the Windows PC:** real files playing as before (and `hwdec-current` on a real GPU), thumbnails and
  posters from real files, casts through each hardware H.264 encoder (NVENC, QSV, AMF; the runner has no GPU, only
  Media Foundation's software H.264 encoded there); then the set is published (`docs/v2-beta-release.md`) and the
  item is done.

### V2-12. Previews and posters through a preview core of mpv (done, 2026-12-10; required for version 2)

**Where it stands (2026-12-10):** built on both systems, from #94 on: the second libmpv core, the HDR storyboard,
the exact frame with its Auto / Always / Off verdict, the crop, the home screen's poster from the frame on screen
(step 3) and a link's exact frame under a resting cursor (step 4), the last two run on macOS and written for Windows,
not yet run there (below, "Steps 3 and 4"). The steps and measurements below are the record of how it got there.

The owner's decision: version 2 ships with this. Today the seekbar's previews, the exact frame under a resting
cursor and the home screen's posters are decoded by our own FFmpeg session (`src-skathi/src/thumbs.rs`, version 1's
`thumb_service.rs` without Tauri): software decoding, color rebuilt in `color.rs` (Dolby Vision profile 5 only
approximated, since libavcodec does not apply the RPU), every HDR frame tone-mapped into an SDR JPEG, no preview at
all for network sources, and a torrent read a second time. The design is in
[native-frames.md](native-frames.md), "What the render API makes possible"; this item makes it a commitment.

**The model.** A second libmpv core in the same process, for as long as a file is open, always paused: no audio, no
window, low priority, its own demuxer and decoder, its own render context (`mpv_render_context`) on the **same GPU
device** as playback (the host's D3D11 device on Windows; the Vulkan render API on macOS — on the OpenGL interim path
there is no gpu-next for it), with **playback's color options** passed to it. A hover seeks it and renders one frame
into a small texture of its own, which goes to a Skathi surface as a texture. Not thumbfast's model (a second mpv
process over IPC writing 8-bit BGRA files), and no libmpv patch (`mpv-patches.md` §6, a second decoder inside libmpv,
is the one that conflicts most with upstream).

**What it must give:**
- color identical to playback by construction, Dolby Vision included;
- **HDR previews in an HDR window**: the texture stays in playback's HDR format (PQ/BT.2020 into the layer formats of
  KNOWN-ISSUES 25 on macOS, HDR10 on Windows), never an SDR JPEG; SDR windows get playback's own tone mapping;
- hardware decoding for the exact frame under a resting cursor (today up to 1.3 s on 4K HEVC 10-bit, 1.9 s on 4K60
  VP9);
- previews for network sources (links, ytdl): one request per resting cursor; no background storyboard for a stream;
- the home screen's poster from the **last frame playback presented**, read back when the file closes (before the
  producer releases that texture), for every source including streams and torrents with holes; today's
  `poster_usable` check in front of it (credits, black), the storyboard frame as fallback, the existing posters kept.

**Rules it must keep:**
- playback first: the preview core never takes the hardware decoder session playback needs; where the GPU limits
  sessions, it falls back to software decoding, then to today's FFmpeg path;
- torrents: the preview core reads only pieces already downloaded (the buffer map), never asks the swarm for a piece
  for a preview;
- the background budget of [rules/thumbnails.md](rules/thumbnails.md) (capped threads, duty cycle, QoS, suspended
  while casting, slower on battery) for anything it does unasked;
- the private-file rules of today's previews (`thumbs::is_private`), and the disk cache's place and limits.

**Order.**
1. Measure: a second core's GPU memory and start-up (integrated GPU too), hardware decoder session limits, its seek on
   long GOPs, the read-back of a presented 4K frame.
2. The preview core for the exact frame under a resting cursor, HDR included; the storyboard stays on `thumbs.rs`.
3. The poster from the last presented frame.
4. Previews for network sources through the preview core.
5. Only if step 1's numbers favor it: the storyboard through the preview core too (a GPU read-back per cell for the
   disk cache), and then `color.rs` and the preview half of `thumbs.rs` go. *Superseded for HDR files by "The
   storyboard in HDR" below: the storyboard stays on `thumbs.rs`, which gives each HDR cell a PQ picture — so
   `color.rs` stays whatever step 5 decides for SDR files, since that HDR path is `color::yuv444_16_to_pq`.*

Done when a hover over an HDR film in an HDR window shows an HDR frame in playback's color, a resting cursor gets its
exact frame at hardware speed, a link has previews, and every card on the home screen has a poster.

**State, 2026-12-06: steps 1 and 2 on macOS.** The core is `src-skathi/src/macos/preview.rs`, its keeper
`preview_host.rs`, its layer `preview_layer.rs`; `frameplayer --preview-selftest` measures it without a window, and
`src-skathi/scripts/preview-bench-clips.sh` makes the clips. What the numbers changed in the model above:

- **Not for as long as a file is open.** The core is made by the first resting hover and closed 6 s after the last
  one, and before playback opens another file. Made on playback's device it shows its first frame in 90 to 240 ms
  (530 ms on a device of its own), closes in 5 to 15 ms and leaves nothing behind over eight cycles; held open it
  costs a decoder session and, on a 4K HEVC file, about 200 to 260 MiB of footprint and 340 to 410 MiB in the system's
  decoder service.
- **Hardware decoding is not always the fast one.** Apple silicon, the same twelve hovers, playback running: 4K HEVC
  10-bit answers in a median 67 ms with VideoToolbox against 206 ms in software, but 1080p H.264 in 100 against 65,
  and 4K60 VP9 in 541 against 204. So the core times both on the file, once, after the first answered hover (three
  seeks each), keeps the faster, and remembers it for the file's kind.
- **The frame goes to a native layer, not to a Skathi surface**: `<sk-layer name="preview">`, a CAMetalLayer tagged
  as the video's is, so an HDR frame is PQ on the display's headroom and nothing is converted for the page. The
  popup is moved by a CSS transform, which does not reach a native layer, so the element is laid out at the popup's
  measured box (`PreviewLayer.svelte`).
- **Session limits were not met** on Apple silicon: fourteen VideoToolbox sessions at once, playback's untouched.
  The rule stays in code: playback's `hwdec-current` is read around the core's start, and a core that cost playback
  its decoder is made again in software.
- **Read-back of a presented 3840x2160 10-bit frame** (step 3): 0.5 to 2.6 ms for the copy out of its IOSurface.

Exact frame under a resting cursor, median / worst of twelve hovers, ms, playback running at 3840x2160 on the same
device (M3 Max; synthetic clips, 2 s groups of pictures unless said):

| clip | `thumbs.rs` | preview core |
|---|---|---|
| 1080p30 H.264 | 52 / 88 | 64 / 94 (software kept) |
| 4K30 HEVC 10-bit HDR10 | 214 / 416 | 73 / 137 (hardware kept) |
| 4K60 VP9 | 188 / 462 | 195 / 470 (software kept) |
| 4K30 HEVC HDR10, 10 s groups | 1125 / 1946 | 252 / 474 (hardware) |
| 1080p30 H.264, 20 s groups | 453 / 772 | 468 / 766 (software) |

Windows (`src-skathi/src/windows/preview.rs`, headless so far; an RTX 5080, D3D11VA, the same clips and hovers, playback's
stand-in running through both columns; on the Mac the `thumbs.rs` column was taken without it):

| clip | `thumbs.rs` | preview core, hardware | preview core, software |
|---|---|---|---|
| 1080p30 H.264 | 51 / 89 | 13 / 22 | 50 / 85 |
| 4K30 HEVC 10-bit HDR10 | 237 / 474 | 44 / 119 | 220 / 428 |
| 4K60 VP9 | 180 / 414 | 122 / 256 | 177 / 409 |
| 4K30 HEVC HDR10, 10 s groups | 1253 / 2240 | 215 / 292 | 1127 / 1989 |
| 1080p30 H.264, 20 s groups | 478 / 804 | 93 / 198 | 478 / 813 |

There hardware wins on every kind of file. The core starts in 135 to 250 ms; a 4K HEVC hardware decoder holds about
880 MiB of GPU memory while it is open (130 MiB in software) and gives all of it back when closed; eighteen decoders
at once met no session limit, only memory (13 GiB); the read-back of a presented 4K frame is 3.3 ms. **A device of
its own, on Skathi's adapter, not playback's**: two cores on one D3D11 device need a lock around every
`mpv_render_*` call that playback's presents would wait behind, the one run that dropped playback frames was a shared
one, and sharing saves 45 ms once per file. An integrated GPU was not measured (the test machine exposes none).

Where software is kept the time is `thumbs.rs`'s own, and the gain is the picture: playback's renderer and color
options, no JPEG. Not done in step 2: a file still downloading keeps `thumbs.rs`'s exact frame;
the routes other than `child` (`FPUI_ROUTE`, a developer's switch: no viewer is ever on one) have no shared device and keep it too.

**Next, in this order (the owner, 2026-12-06):**

1. **Step 2 on screen on Windows**, to the macOS rules (`preview_host.rs`), with the decoder timing.
2. **A cropped picture**: done on macOS (2026-12-06), written for Windows and not yet run there. The keeper reads
   playback's `video-crop` and `video-aspect-override` at each hover and makes the core again when one changed
   (the decoder verdict is kept, so that costs one start), and the core's frame takes its shape from the cropped
   output, which is the shape of the page's box. The viewer's rotation is not carried: the popup's box and the
   storyboard's frames do not follow it either.
3. **A hybrid for where there is no storyboard yet** (2b). The storyboard of a 4K episode took 46 to 52 s on the M3
   Max, and until a cell exists the popup under a moving cursor is empty. There the core answers the moving cursor
   too, with `absolute+keyframes` seeks (one frame to decode: the best case of the twelve exact hovers was 33 to
   43 ms on the 4K files), throttled as the grid requests are, and the exact seek when it rests, which is
   thumbfast's scheme. Where the cell exists the grid frame stays: it costs nothing. **Decided (the owner,
   2026-12-07):** the core then opens with the file, not at the first rest; a file still downloading stays out (the
   buffer map). Still to decide: what the popup shows for a keyframe several seconds from the cursor (a mock of
   marking the keyframe's own time was shown to the owner).
4. **Keep the decoder verdict** across runs (a file in the data directory, keyed by the GPU and its driver or OS
   version), and do not take the hardware decoder for a preview when GPU memory is short (880 MiB for 4K HEVC on
   D3D11VA): proposed on Windows, never triggered, so untested.
   **Decided 2026-12-07: this becomes the setting's "Auto", and Auto is the default.** (Changed 2026-12-08 by the
   owner: **Off is the default**. An install with nothing stored follows it, as does the old switch's stored
   "off"; a stored Auto was written by a choice or a moved limit and is kept, `exact-mode.ts`.) The exact frame is a choice
   of three, Auto / Always / Off. In Auto the first rests on a kind of file (codec, size, bit depth) are measured:
   the time to the exact frame with each decoder, and whether playback delayed or dropped frames meanwhile. Within
   the limits the exact frame stays on for that kind with the faster decoder; outside them the storyboard frame
   stays. The verdict and the decoder go to the same file, so a kind is measured once per GPU and driver. The
   limits are provisional until a weak machine is measured (below); a throttled run (the process held to two
   cores, software decoding and software rendering) can show that the verdict trips, not where the limits belong.
   **Built (2026-12-07), run on macOS, written for Windows and not yet built there**: `src-skathi/src/preview_verdict.rs`
   holds the kind (codec, a size class of the coded picture, bit depth, whether the rate is 48 fps or more, and
   whether nine in ten of its keyframes are more than 4 s apart, read from the container's index at the first rest:
   the same codec and size answered in 38 ms with keyframes 2 s apart and in 77 to 262 with 10 s), the
   rule and the file (`preview-verdicts.json` in the data directory, by machine: the GPU and the macOS version and
   build, or the adapter and its driver's version). Limits: a median over the viewer's limit (200 ms by default, the owner's eye on 2026-12-07; a slider in
   Settings beside Auto, 0.1 to 1 s; the file keeps the measured time, not the answer, so moving the limit
   measures nothing again; the time kept is the larger of the decoder timing's median and the
   median of the rests on the kept decoder, since the timing seeks near where the core already is), or playback dropping at least
   3 frames more than its own rate with nobody hovering (5 s of playing on the same file) predicts **and** at least
   twice that; a window over a paused picture leaves the drops to a later rest. Delayed frames are logged, not
   judged. In Auto a refused core, a link, or a verdict of "off" leaves the storyboard's frame: `thumbs.rs`'s exact
   frame is asked only by Always (and for a file still downloading, as before). The old switch's "on" became
   Always, its default Auto (Off since 2026-12-08). `FPUI_PREVIEW_VERDICTS=<path>` names the file; `FPUI_PREVIEW_AUTO_SLOW=<ms>` and
   `FPUI_PREVIEW_AUTO_DROPS=<n>` make a run look slow or dropping. M3 Max, playing: 4K HEVC 10-bit on, hardware,
   median 116 ms, no drops, and a second run opened on the kept decoder without timing; the switches turned it
   off and the popup kept the storyboard. The GPU-memory half of this item is not built.
5. **The storyboard in HDR** (the owner, 2026-12-07: yes): step 5 of the order above is no longer conditional for
   HDR files. A moving cursor over an HDR film showed tone-mapped SDR cells and only the resting frame was HDR.
   **Built on macOS (2026-12-07) and on Windows, where the cells are tone-mapped as mpv maps the picture.** Not
   through the preview core:
   `thumbs.rs` keeps the storyboard and gives each cell of an HDR file a second picture, PQ in BT.2020
   (`color::yuv444_16_to_pq`: the matrix alone for HDR10, linear light for HLG, PQ in BT.709 and Dolby Vision
   profile 5, the last with the SDR path's calibration), an 8-bit JPEG with ordered dither, kept beside the SDR
   one in memory and in the cache (v7). That is the signal the core writes on the layer (PQ, BT.2020, no tone
   mapping on macOS), so the host draws the cell on the same `<sk-layer name="preview">`: a second CAMetalLayer
   right under the exact frame's, the exact frame fading in over a cell in 0.14 s as it did over the page's
   frames. The page asks `thumbLayered` (an HDR file playing as HDR, two flags) at each hover, then `thumbShow`
   in place of `thumbGet`, and `previewAsked` first, so the layer keeps the page's order of requests. An SDR file,
   `FPUI_HDR=linear` and `FPUI_HDR_FMT=16` keep the page's JPEGs.
   Rejected: **the page drawing HDR images** (the page's colors stop at SDR white until Skathi 281/282);
   **the core drawing the storyboard** (identical color by construction, Dolby Vision included, but a decoder
   session and 200 to 600 MiB held for the whole hover and the whole pass, which the keeper exists not to do,
   and a read-back per cell for the cache, to gain only on profile 5).
   Measured on the M3 Max (HDR display), a synthetic HDR10 pattern placed at known levels (gray 1 to 1000 nits,
   eight colors at 100 and at 400 nits), cell against the core's exact frame at the same position, both as
   they reach the layer: gray within one 8-bit PQ code (0.0 to 3.5 % of luminance), colors within 0.2 to 7 %
   of luminance and 0.001 to 0.046 in chromaticity; the SDR cell it replaces was 51 to 90 % darker as shown, up
   to 0.39 off in chromaticity. The storyboard of a 4K HEVC HDR10 minute: 240 cells in 48.1 s against 47.0
   (processor time 40.4 s against 40.3), PQ cells 2.4 MB in memory, cache file 4.3 MB against 2.3. Footprint
   with the same hovers on the same clip: 1337 MB against 1336. A cell already in the storyboard reaches the
   layer in 0.6 to 4 ms (decoding the JPEG and packing 10-bit words: 0.4 to 0.7 ms). Not measured: a Dolby
   Vision or HLG film on screen (profile 5 stays approximate, as its SDR cells are).
   **Windows.** One swap chain carries both pictures, with no fade, made again when the device or the size
   changes (about 1 ms, no visible frame between). There the core draws the exact frame, as playback draws the
   picture, to the display's peak, and the PQ cell was not: on a 4000-nit master a 1000-nit gray was 975 nits in
   the cell and 424 in the exact frame; on the 4K bench film (saturated color bars far above its 1000-nit
   metadata) the cell averaged about 3020 nits against 551. So the host tone-maps a cell before it goes on the
   chain (`src-skathi/src/windows/tonemap.rs`), the way mpv does, read from the libplacebo this libmpv carries
   and from the shader mpv's trace log prints: the `spline` curve between the file's static peak and the
   target's, applied per cone with the max-RGB film blend (`hdr-film-strength` 0.3), and the perceptual gamut
   map, which runs for a P3 master because P3's red lies a hair outside BT.2020 and soft-clips saturated
   channels above 70 % of the peak. The values are mpv's: playback's core is read every half second and at a
   display change (`video-params` for the metadata and the mastering primaries, `target-peak` and
   `target-contrast` for the target, since the render API leaves `video-target-params` unavailable, and the
   tone- and gamut-mapping options); a setting the model does not reproduce (another curve, contrast
   recovery, dynamic metadata, inverse tone mapping) leaves the cells unmapped and says so in the log. The model
   is baked into a 3D table over the cell's 8-bit codes, made in the background once per file and target (25
   to 95 ms over the processor's threads, about 2.4 MB), tetrahedral between nodes every fifth code and the
   model itself, memoized, in the cubes interpolation misses; a cell takes 1.0 to 1.8 ms more.
   Measured (display peak 1038 nits), cell against the core's exact frame as both reached the screen: the
   4000-nit pattern within -4 to +4 % on every gray and color (one, magenta at 1500 nits, +5.8 % in the
   pictures given, +3.7 % on screen), where it was -29 to -80 %; the bench film 532 nits against 547 on
   average (p99 761 against 775). A master within the peak keeps its grays to one 10-bit code, two at 975
   nits where mpv's curve already bends (mpv runs it even there, its black point not being the display's),
   and a channel above the peak is clipped as mpv clips it (the 1000-nit pattern's blue at 400 nits: the
   cell went from +109 % to -4 % of the exact frame). The request order held under fast jumps (no cell out
   of order; a stale one is dropped before it is mapped); no black frame at the swaps in 240 fps recordings;
   memory unchanged within noise. Not measured: HLG and Dolby Vision on screen, and a real display change
   (a `target-peak` changed over mpv's IPC made a new table within half a second).
6. **Interface text brighter than SDR white** over an HDR picture, at 1.8 times SDR white on both systems (the
   owner, by eye, 2026-12-07; the level does not follow the picture). It needs the engine: Skathi issues 281
   (page colors above white, bounded by the headroom) and 282 (a window in HDR without a half-float surface).
   Until then the denser shades and plates under `@media (dynamic-range: high)` carry the readability (the precise
   seek's hint plate at 0.9: 4.6 : 1 computed on macOS, not measured on Windows). HDR glass is rejected.
   **Unblocked 2026-12-08: all of it is accepted upstream** — argon-chat/skathi#283 and #287 (a window asks for HDR
   output, idle and minimized pop-out windows included), skathi-gpui#17 and skathi#286 (colors above SDR white,
   merge commit `b8311b49`). The player is pinned to `5ae34bc5` and uses none of it yet. In this order:
   1. **Move the pin** to Skathi master with #286 (`b8311b49` or newer; the three `rev` lines of
      `src-skathi/Cargo.toml`) and build on both systems: the window.gpu shader pipeline changed upstream between
      `5ae34bc5` and master.
   2. **Ask for HDR output through the engine** (`request_hdr_output` / `appWindow.hdrOutput`) in place of today's
      workaround.
   3. **The bright text**: 1.8 times SDR white on both systems, written as `color(srgb-linear …)`. What Skathi does
      not do and the page has to respect: a page color alone does not put the window in HDR (a surface or the
      explicit request does); images, sprites and inline SVG without `currentColor` are clipped at SDR white; `hsl()`
      has a step at l = 1 (argon-chat/skathi#285, open), so bright colors go through `color()`, never `hsl()`.
   4. **`sk check` after the move**: the new SK4009 warns on a color above white written in a form that will be
      clipped.
   Covered by unit tests in Skathi only, not seen on screen (do not write these down as checked): the brightness cap
   by the display's current headroom on Metal (Skathi's author asked to look on an EDR display in #286), the fall to
   brighter-than-white under `dynamic-range-limit: standard`, and the fallback to the content's headroom when a
   display reports no current one.
   **State, 2026-12-07 (`v2-hdr-text`, stacked on `v2-12-preview-core`):** steps 1 to 4 done. The pin is Skathi
   `f708c543`, with no change to the player's code for the move. The page asks for HDR output while an HDR file is
   open (`appWindow.hdrOutput`, `shell/hdr-text.svelte.ts`); the 1x1 surface of the prototypes is gone. The tones,
   the rules and the title bar's mark in two `currentColor` masks are the prototypes' (`Overrides.svelte`,
   `AppMark.svelte`). On Windows the host reports when the window is in half float (`windowHdr`) and the shades
   and plates take the denser alphas the prototype used there (`hdr-tones.ts` `halfFloatAlpha`). `sk check` gives
   no SK4009. Measured on macOS (built-in XDR display, classic bar over the flat 1000-nit part): the times and icons
   read 1.45 times SDR white (#e8e8ec at 1.8), as in the prototype; an SDR file never switches the window; an SDR
   file opened after an HDR one switches it back to 8 bits. Not yet seen on Windows.

**Windows on an HDR desktop (2026-12-06, SDR white 240 nits, peak 1038, headroom 4.3):** the popup matches playback
within one PQ code on flat patches (about 1000 nits and a 90-nit gray) for the HDR clips, and for the SDR clip after
the fix above; every popup showed the hovered frame; hovers 48 to 71 ms on 4K HEVC, 13 to 22 ms on 1080p H.264.
Headless numbers did not move from the forced-HDR run (4K HEVC 44 / 122 ms, +878 MiB of GPU memory). Playing 4K HEVC
kept its hardware decoder and 30 fps with no drops through eight hovers; delayed frames +42 with the exact frame on
against +22 with the storyboard alone.

**Steps 3 and 4 (2026-12-10).**

- **The poster is mpv's screenshot of the frame on screen, not a read-back of the presented texture** (the owner,
  2026-12-10). The presented frame of an HDR film is PQ in BT.2020 (or extended linear), so a JPEG of it needs an
  HDR-to-SDR mapping of our own on both systems; `screenshot-to-file … video` renders the same frame through
  playback's renderer and maps it to SDR there, and the route existed already for links. `frame-poster.ts` takes it
  for every source — a file, a torrent (filed with its file on disk as the source, as its own capture did, so the
  link switch keeps it), a link (behind that switch) — at close (back to the start screen, another file opened, a
  playlist move: `before-close.ts`, awaited before mpv is told, until mpv has the frame and at most 700 ms) and on
  the link schedule while it plays (a first frame after 30 s, then every two minutes and whenever a pause settles),
  which is what covers a window closed or the app quit. `poster_from_frame` files it at the wide cards' 960 px
  (it was the small cards' 320) behind `poster_usable`, and `posterOf` reads it before anything is decoded, so a
  refused or missing frame leaves the decode from the file as before. The torrent's capture from its buffered map
  (`poster_capture`, `rgb_score`) is gone: it read the file a second time for what the screen already has.
  Measured on the M3 Max, a release build: the close waited 59 to 131 ms on a 1080p H.264 file and 108 to 380 ms
  on a 4K HEVC HDR10 one (the first run of the set), the poster the frame on screen within the half second the
  close took (64.0 s where the position was written at 63.4).
- **A link has storyboard cells over what playback has loaded** (2026-12-20, `stream_cells.rs`; docs/rules/thumbnails.md):
  made of mpv's own cache, with no request to the server. What follows is the rest of its length.
- **A link's frame under a resting cursor** (`thumbs.stream`): no storyboard and no frame service, whatever the
  exact-frame setting says (the owner, 2026-12-10: Off would leave a link with no preview at all); a moving cursor
  shows the time. The core opens what playback opened (`stream-open-filename`, so yt-dlp is not run again) with
  playback's network options carried as nodes (`preview_link.rs` `CARRIED`: headers, cookies, user agent, proxy,
  `stream-lavf-o`), is not timed and has no Auto verdict (a network's time is not the machine's). A torrent's
  loopback address is refused: the page asks with its file on disk. Measured against a local range server: the
  core's open took three requests (the start, the index at the end, the data), then one request per rest of about
  one group of pictures (1.1 MB at 6 Mbit/s); the exact frame in 40 to 46 ms; a header with a comma in it reached
  the server whole. A link the core cannot open loses the popup's frame for the file.
- **Not yet:** either step on Windows on screen; a yt-dlp source (an EDL of separate video and audio) and a server
  slower than loopback; whether the close's wait (audio goes on under the start screen meanwhile) is noticed.

**Measurements still owed:**

- **Against thumbfast**, the same clips and hover positions, `hwdec` off (its default) and on, on both systems: time
  to the keyframe frame under a moving cursor, time to its exact frame after the cursor stops, its process's memory.
  It is the nearest thing to compare with (a second mpv process over IPC, raw 8-bit BGRA through a file, deblocking
  skipped and `vd-lavc-fast`, no HDR output, no Dolby Vision handling, no decoder timing: hardware decoding is a
  manual option there), and nothing here has been timed against it.
- **A weak machine**: integrated graphics and 8 GB, where the second decoder's memory and the decoder timing itself
  cost the most. Both machines measured are the top of their lines.
- The Mac's `thumbs.rs` column again with playback running, as Windows' was.
- **On an HDR display**: a change of display while the core is open (Windows), and whether the macOS preview shows
  an SDR file as playback does there. Windows did not until its preview took playback's HDR10 target for every file:
  a 50 % gray was 51 nits in the popup against 45 under it at an SDR white of 240.
- **After the decoder timing has run on Windows**, each later render costs 30 to 60 ms more and the core holds about
  145 MiB more GPU memory; not explained yet.
- **The first exact frame on Windows** is slow; not yet broken down.
- **The storyboard in HDR**: HLG and Dolby Vision on screen, the mini player, and a cropped picture.
- **The 0.9 plate's contrast on Windows** (computed on macOS only).

**Left to decide or build:**

- Auto keeps the hardware decoder off the preview core when GPU memory is short (the other half of item 4, above).
- Auto has no fallback through `thumbs.rs`'s exact frame when the core is refused or judged off: the storyboard frame
  stays. **Decided (the owner, 2026-12-07): it stays so.** Auto exists to spare a machine that is too slow for the
  exact frame, and a fallback would load it exactly where Auto decided not to.
- The hybrid of item 3, for files with no storyboard yet.

- **Real films** beyond the one series measured on the Mac (first episodes, playback running: 1080p H.264 108 / 186 ms
  before and 107 / 178 after; 2160p HEVC with Dolby Vision 485 / 944 and 113 / 190; 2160p HEVC SDR 480 / 864 and
  120 / 184).

## The owner's proposals of 2026-12-06

Seven proposals about the seekbar, the controls, audio, screenshots, the window's shape and the media information,
each read against the code as it stands on `v2-unified`. An eighth, the interface shaking while a corner is dragged,
is under "Considered", declined. The numbers start at V2-15: V2-13 and V2-14 are the drafts of 2026-12-05 (one player, sponsors on the landing).
Paths are under `src-skathi/app/src/lib/` unless they say otherwise.

### V2-15. Precise seeking: a threshold, and a switch per place (done, 2026-12-06; the on-screen check open)

**Done.** As the steps say, with the recommendations taken: off in the window, on in the mini player; a
threshold of each place's own (80 px in the window, the top of 60–80, since the habit it guards against is a
pointer well above the bar; 40 px in the mini player), shown as a slider (0–160 px by 5) under its switch only
while that switch is on, so one row per place and no shared value that is wrong for one of them. The switches
and thresholds are `precise-prefs.svelte.ts` (localStorage, as the seekbar's other choices; to move into V2-3's
layers with them), read at the press by the place the bar is in (`onSeekDown(e, place)`). Off, the drag is
`seekFrac` again, version 1's absolute drag; the seek flags are untouched. The hint is the scale as a number
(`seek.precise_scale`, one decimal, the locale's separator) past the threshold. The rows are in the seekbar's card
of Settings → Appearance (`LookTab.svelte`), not in `LookChoices.svelte`, which is shown only where the bar can be
a panel: the drag is the same on every bar. Not seen on screen yet; `kdrag` of `FPUI_GLASS_SEQ` with a lift
measures the precise drag only with the window's switch on in its data directory.


**Priority: high (the owner). Size: small, two or three days with the tests.**

Out of habit a viewer drags the seekbar with the pointer well above it, and then the handle stops following the
pointer: the drag has become the precise one without being asked to. Wanted: precise seeking on by default only in
the mini player, a threshold before it begins, a switch for the window and one for the mini player, and a way to
see that it has begun.

**Today.** `precise-seek.ts`: while the bar is held the drag is relative from the press, and the share of the
pointer's movement the playhead takes falls from 1 at the bar to `PRECISE_MIN` (0.1) at `PRECISE_FULL_PX` (200 px)
above it, evenly in log scale. It begins at the first pixel: `dragFrac` in `seek.svelte.ts` measures `lift` from the
top of `.seekwrap`, and `seek.precise = lift > 0`. The hint (`PreciseHint.svelte`, `seek.precise_hint`, "Drag up to
seek precisely") shows for every drag at the top of the picture, dim, and turns white while `seek.precise` is set;
it does not say how fine the drag is. Neither the threshold nor the curve is a setting, and the window and the mini
player behave the same.

**Steps.**
1. `preciseFactor(lift, start)`: 1 up to `start` px above the bar, then the same curve over the next
   `PRECISE_FULL_PX`, so passing the threshold changes nothing at once (the drag is relative already, so it never
   jumps). `seek.precise` becomes "past the threshold". Unit tests next to `precise-seek.test.ts`.
2. Two switches and one threshold through V2-3's layers: *Precise seeking in the window* (default off), *in the mini
   player* (default on), *Begins this far above the bar* (a slider in px, default to be chosen, see below). With
   precise seeking off the drag is absolute again, the playhead under the pointer as in version 1, wherever the
   pointer is.
3. The hint follows the switch: no hint at all where precise seeking is off; where it is on, the dim line until the
   threshold, then the scale itself ("×0.3", or a short bar that fills) in place of the sentence, so the viewer sees
   both that it began and how fine it is. The line stays in the mini player's place of today.
4. The rows in Settings → Appearance, beside the seekbar's other choices (`LookChoices.svelte`, `look.*` keys);
   onboarding does not ask about it.
5. Strings, in ru/en/zh: the two switch labels, the threshold's label and hint, and the scale's format if it is
   text.

**Decided (the owner, 2026-12-06 and 12-07).** The window: off by default. The mini player: on, from 40 px. The
indicator: the scale as a number. The mini player's reach: its bar is near the bottom of a small picture, so the
finest scale (×0.1) is reached over a shorter lift there than in the window.

Touches the same pointer handlers as V2-12's hover work (`onSeekMove`, `onSeekHover`); built after V2-12's step 2
or on the same branch, not beside it.

### V2-16. The hover preview waits for a resting pointer (done, 2026-12-06; the on-screen check open)

**Priority: medium (proposed). Size: small, a day.**

A pointer passing over the seekbar on its way somewhere else opens the preview for a few frames, which blinks.
Wanted: a minimum time the pointer must rest on the bar before the preview shows.

**Today.** The popup opens on the first `pointermove` over `.seekwrap`: `onSeekHover` (`seek.svelte.ts`) sets
`seek.hoverTime`, and `SeekBar.svelte`'s `previewOpen` is `previewShown(seek.hoverTime !== null …)`
(`drag-preview.ts`). The 70 ms in `thumbs.svelte.ts` (`SETTLE_MS`) is something else: how long the pointer must stay
still before the **exact** frame is decoded in place of the storyboard's; the popup, the time and the storyboard
frame are there before it. Leaving the bar closes the popup at once (`onmouseleave`).

**Steps.**
1. A pure gate beside `previewShown`: open only once `seek.hoverTime` has been set continuously for `delay` ms;
   leaving the bar resets it. Once open, moving along the bar keeps it open with no new wait, and a return within a
   short grace (about 300 ms) opens it again at once, so scanning back and forth never waits twice.
2. A press is never delayed: a drag and its popup (or none, by `dragPreview`) work as today, and the time readout
   on the bar is not affected.
3. The storyboard request (`requestThumb`) waits for the same gate, so a pass does no decoding work either.
4. A setting only if the owner wants one (below); the constant in `seekbar.svelte.ts` otherwise.
5. Tests: the gate's timings as a unit (no `$effect` in tests); the mini player's popup through the same gate.

**Open questions.**
- The delay: **decided 2026-12-06, 60 ms** (`HOVER_REST_MS`): built with 120 ms first, which the owner found slow on
  screen; 50 ms felt right and 60 was chosen for a margin, by hand, not measured against recorded pointer passes.
- A setting for it: no (recommended, a constant tuned once), or a slider in Appearance beside the preview's place.

Overlaps V2-12, which replaces what the popup shows (the preview core's frame) but not when it opens; the gate is
in front of both and should be built in the page, not the host.

### V2-17. The volume slider keeps the controls up while it is held (steps 1 to 3 done, 2026-12-06; the in-process check of step 4 open)

**Priority: high (proposed: a bug with a known cause). Size: small, half a day.**

Dragging the volume and taking the pointer outside the window hides the interface under the drag. The seekbar's
drag does not.

**Why.** The bars stay while `chrome.pointerIdle` is false (`chrome.svelte.ts`), and that term has `!seek.dragging`
in it, so a held seekbar keeps them wherever the pointer goes. There is no such term for the volume: what keeps the
bars over it is `chrome.oscHover`, a hover flag reconciled against the target of every mouse move
(`reconcileHover`). Outside the window the moves no longer land on `.osc`, the flag drops, and the hide countdown
runs out under the held slider. The popup slider (`Controls.svelte`, `pressVolume`) has a second fault of the same
kind: its `away` handler on the document's `mouseleave` calls `endVolumeDrag`, so the drag itself ends when the
pointer leaves the window. The row's slider is a plain `<input type="range">` and the page does not know when it
is held at all.

**The fix, in a sentence:** a `chrome.sliderHeld` flag (or one `held` counter shared with the seekbar), set on the
press of either volume slider and cleared on its release or `pointercancel`, added to `pointerIdle` beside
`seek.dragging`, with the popup's `mouseleave` handler leaving a held drag alone.

**Steps.**
1. The flag, set by `pressVolume`/`endVolumeDrag` and by `pointerdown`/`pointerup` on the row's `.volumebar`; also
   cleared on the window's blur, so a release outside the window that never arrives cannot pin the bars.
2. The popup's `away` handler ignores `mouseleave` while the drag is held; the release outside ends it
   (`pointerup` on the window by capture, as today).
3. The same for any other slider on the bars, if one is added; the picture sliders keep `tuning`, which hides the
   bars on purpose.
4. Checked in process on both systems: drag out of the window and back, release outside, the mini player.

### V2-18. Switching the audio track, measured (steps 1 and 2 measured on macOS, 2026-12-07; Windows planned)

**Priority: medium (the owner). Size: the measurement a day; the fix unknown until then.**

A switch of the audio track feels slow, perhaps more with some files. To find out whether it is a regression
against version 1 and where the time goes.

**Today.** The page's side is the same as version 1's: `selectTrack` in `tracks.svelte.ts` (ending a mix first
through `clearMixGraph` when one is set) calls `selectTrack` in `player/tracks.ts`, which sends one
`command('set', ['aid', id])`, shows the track's name on the OSD at once, and re-reads the track list 200 ms later.
So the delay a viewer hears is mpv's: a new audio decoder, the audio chain (`af`, leveling) built again, the output
reopened, and for most containers a seek of the demuxer to fetch the new track's packets from the current position
(more for files whose audio is far from the video in the file, or that are read over a network or a torrent). What
differs from version 1 is under the page: our own mpv builds, the audio output on each system, the leveling filter.

**Steps.**
1. A probe in process, both systems, version 2 against version 1 on the same machine and files: the time from the
   `aid` write to the first audio sample of the new track (`audio-pts` moving after `aid` changes, and mpv's log at
   `v` for the `ao`/decoder steps). Files: MKV with several AC-3/DTS/E-AC-3 tracks, MP4 with AAC, an audio track
   external to the file, a torrent, a link.
2. The same with leveling off, with the cache full and empty, and paused.
3. From the numbers: a regression to fix in our build or options, an mpv behavior to work around (for instance
   keeping the output open across a switch), or a file property to accept.

**Open question.** Whether a switch while paused should seek to refresh audio at all; decided after step 1, since
it may be most of the delay. **The owner, 2026-12-07:** steps 1 and 2 on macOS now; Windows stays planned.

**Measured on macOS, 2026-12-07** ([v2-audio-switch.md](v2-audio-switch.md)): no regression. Version 2's mpv 0.42
switches in the same time as version 1's 0.41 overall: a median of 104 against 103 ms over 280 switches each, the
slowest 246 against 245 ms, on a MacBook Pro's built-in speakers. Cell by cell (10 switches each) the medians differ
by up to 37 ms, either way; the cells where version 2 is slower are all right after a seek, mostly with leveling
off (19–31 ms), a lean 10 switches a cell cannot confirm. The time is mpv's:
- 1–2 ms to select the track and open the decoder;
- about 45 ms to close the output when the decoded channel layout or sample rate changes, plus 3 ms to open it again;
- 30–40 ms of output latency;
- 10–70 ms more with leveling, the most on a link whose audio is far from the video.

Step 3 for macOS: **accept today's behavior, and `gapless-audio` is not set.** `gapless-audio=yes` would keep the
output open, putting every switch at 30–40 ms, but it fixes the session to its first format. **The open question is
answered: no seek.** mpv refreshes and decodes the new track while paused, and it starts in sync on unpause: as fast
as a plain unpause when the output is kept, and in about 62 ms against 30–36 when the new format reopens it. A seek
sent right after the `aid` write lands on the next keyframe on a local file, up to a whole keyframe interval
forward, paused or playing, in both versions. Not measured: Bluetooth and AirPlay outputs, a torrent with pieces
missing, and Windows (still planned).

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

**Priority: low (proposed). Size: small, a day.**

The owner's report: turning off "the window keeps the video's aspect ratio" means going to the settings. To decide
whether it belongs with the aspect-ratio controls of the context menu.

**Today.** The choice is `windowFit` (Off / Aspect / Size, `window-prefs.svelte.ts`), in Settings → General
(`GeneralTab.svelte`, `ctx.win_fit`) **and** already in the context menu: Window → "Window to video", one row of
three (`ContextRows.svelte`, `part === 'window'`); the app menu's `win_fit` (`app-menu.ts`) switches Off and
Aspect. It has no hotkey. The picture's aspect rows (Auto, 16:9, 4:3, …, `ctx.aspect`) are in the Frame submenu, so
the two things a viewer thinks of as "aspect" are in different submenus and the window's one is not found where the
picture's is.

**Steps (recommended shape).**
1. Under the Frame submenu's aspect row, one toggle row "Window keeps this shape" bound to the same `windowFit`
   (on = Aspect, off = Off; Size shows as on), so the two aspects are seen together. The Window submenu's row stays
   as the full three-way choice.
2. An action `win_fit` in `ACTIONS` (`keys.svelte.ts`), unbound by default, so it can have a key and appear in the
   key editor.
3. Strings: the row's label, in ru/en/zh; the OSD lines exist (`osd.window_fit_*`).

**Open question.** Whether choosing an aspect override in that row while the window keeps the video's shape
should reshape the window to the new aspect (recommended: yes, it is what "keeps this shape" says) or leave it.

**Done.** The Frame submenu's row is `ctx.aspect_window` under the aspect row, and the action `win_fit` (group
"view", unbound) is in the key editor; both, and the app menu's `win_fit`, go through `toggleWindowShape`
(`shapeToggled` in `window-fit.ts`: off → aspect, aspect or size → off). The open question was decided yes, and
needed no code: the window's shape is the decoder's display size (`video-params/dw`, `dh`, `decodedShape`), mpv
applies `video-aspect-override` there, so an override is a new shape and is fitted once like any other.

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

mpv's own `interpolation=yes` with a `tscale` filter: when the film's frame rate
does not divide the display's (24p on 60, 120 or 144 Hz), a refresh that falls
between two frames gets a blend of them, weighted by where it falls, instead of
one frame held for an uneven number of refreshes. It removes the uneven cadence
(judder). It does not invent motion, so it is not the 24 → 60 "smooth video" of a
television or SVP (that is V2-35).

Why it is cheap in version 2: it needs `video-sync=display-resample`, and on
Windows the host already plays a film with it (`src-skathi/src/windows/mpv.rs`,
`FPUI_SYNC`; `windows/app.rs` hands it back after onboarding). gpu-next already
renders a frame once into libplacebo's frame cache and draws the output as a
second pass over it ("frame mixing (1 frame)"); blending is the same pass over
two to four cached frames. The work: the option, a switch in the settings in
three languages, perhaps a choice of `tscale` (`oversample` as the default), and
the measurements.

What it depends on:

- **Pacing first.** `vo_libmpv` has no vsync timestamps: in display-resample mpv
  counts each `report_swap` as one refresh, and a refresh the producer misses is
  invisible to it ([native-frames.md](native-frames.md), the display-sync
  analysis). Without blending a missed refresh is a rare hitch; with blending
  the weights are computed for the wrong moment on every frame after it. The
  fix proposed there (report as soon as `mpv_render_context_render` returns,
  allow a late iteration) comes before this item.
- **macOS.** The Mac host still plays with `video-sync=audio`
  (`src-skathi/src/macos/mpv.rs`, route A), so on macOS the item waits for
  display-resample there, with `display-fps-override` from the display the
  surface is on, as Windows does.
- **Shaders that save a texture.** In display-resample a hook that saves a
  texture on MAIN for a hook on OUTPUT loses it from the second frame on
  (KNOWN-ISSUES, the onboarding sun). Upscaling shaders (ROADMAP 38) and
  blending have to be tried together.
- **Measured before it ships:** GPU cost at 4K and with HDR, frame steps and
  pause (blending is off while paused), dropped and delayed frame counts with
  and without it, on a 60 Hz and a 120 Hz panel.

**Done on Windows (2026-12-13).**

- **Pacing** (`src-skathi/src/windows/vsync_pace.rs`, the layer routes): the
  swap is reported as soon as mpv's render returns, before the fence and the
  present, and a turn may start up to 3 ms past its phase point
  (`FPUI_LATE_MS`) instead of losing the refresh; a turn that is later than
  that moves to the next refresh, and the refreshes it skipped are counted.
  While mpv blends, its repeat refreshes are drawn (with them skipped the
  blend would stop at the first repeat).
- **The switch:** "Smooth motion" in Settings → Video → Picture
  (`interpolation`, an mpv.conf setting like the rest of that card; English,
  Russian, Chinese). `tscale` stays mpv's default, `oversample`: it blends only
  the refresh on which one frame gives way to the next, so the picture stays
  as sharp as without it, and a `tscale` set in mpv.conf still applies. No
  choice of filter is offered. The host follows mpv: blending counts only in
  display-resample (`[frameplayer mpv] frame blending on|off`). mpv itself
  stops blending while paused. Off by default.
- **macOS:** the row is not shown (`windowsOnly`, and the search index entry
  is Windows-only) until the Mac host plays with display-resample and
  `display-fps-override` from the display the surface is on; then the same
  setting applies, and the pacing change has its counterpart in the Mac
  render loop (the analysis in [native-frames.md](native-frames.md)).

Measured on a 240 Hz 4K HDR panel with an RTX 5080: a 60 Hz cadence is a turn
every fourth refresh with mpv told 60 Hz (`FPUI_PACE_DIV=4`), and 120 Hz is
every second refresh. Clips: a 40 s pan, 8 px a frame at 1080p, with a white
marker bar moving at the same pace; 30 s a run; mpv muted. Counts are mpv's
`frame-drop-count`, `vo-delayed-frame-count`, `mistimed-frame-count`. GPU is
the player's share of the 3D engine (`vo-passes` is not available through the
render API).

| Run, 60 Hz cadence | dropped / delayed / mistimed, off → on | GPU 3D, off → on |
|---|---|---|
| 1080p 24 | 0 / 0 / 0 → 0 / 0 / 0 | 1.2 → 2.0 % |
| 1080p 23.976 | 0 / 0 / 0 → 0 / 0 / 0 | 1.2 → 2.0 % |
| 1080p 25 | 0 / 0 / 0 → 0 / 0 / 0 | 1.2 → 2.2 % |
| 1080p 30 | 0 / 0 / 0 → 0 / 0 / 0 | 1.5 → 2.1 % |
| 2160p 23.976 SDR | 0 / 0 / 0 → 0 / 0 / 0 | 1.1 → 1.9 % |
| 2160p 23.976 HDR10 (PQ to the HDR display) | 0 / 0 / 0 → 0 / 0 / 0 | 1.7 → 2.4 % |
| 1080p 23.976 HDR10 | 0 / 0 / 0 → 0 / 0 / 0 | 1.6 → 2.4 % |
| 1080p 23.976 at 120 Hz | 0 / 0 / 0 → 0 / 0 / 0 | 1.2 → 2.8 % |
| 1080p 23.976 at 240 Hz | 0 / 2 / 0 → 0 / 3 / 0 | 1.2 → 4.0 % |
| 2160p HDR10 at 240 Hz | 0 / 4 / 0 → 0 / 5 / 0 | 1.7 → 4.5 % |

At 240 Hz every refresh is drawn while blending, which is where its cost
shows; 24 fps divides 240 Hz, so blending changes nothing on the screen there
(the capture below). The host lost no refresh at 60 and 120 Hz, and 2–7 in
30 s at 240 Hz either way.

The pacing change alone (23.976p 1080p, 30 s, two runs each, blending off): at
240 Hz the host lost 5 and 7 refreshes before it and 3 and 4 after, with mpv's
delayed count 4 and 6 before, 2 and 3 after. At 60 Hz nothing was lost or
delayed either way.

**Judder, from the screen:** Windows Graphics Capture of an 8-row strip through
the marker bar (ffmpeg's `gfxcapture`, a frame each time the screen changes,
with its time), 8 s a run. Each captured place of the bar is read as one frame
or a blend of two neighbors, and each film frame's presence on screen (blends
counted by their weight) is summed. With 3:2 a 24 fps frame alternates 50 and
33 ms; with an even cadence every frame gets 41.7 ms. The spread (sd) of that
presence, off → on: 24p 8.0 → 2.1 ms, 23.976p 8.6 → 4.2 ms, 25p 8.0 → 1.7 ms.
30p at 60 Hz (2:2, nothing to blend) 3.8 → 2.8 ms, and 23.976p at 240 Hz
(10 refreshes a frame either way) 1.3 → 1.7 ms: the capture's own floor. The
bar's distance from even motion falls the same way: rms 4.9–5.1 px → 3.5–3.8 px
at 24/23.976/25p (16 px a frame on screen), and is unchanged at 30p and at
240 Hz. Without blending the places last 12 and 8 refreshes of 240 Hz in turn
(3:2); with it they last 8, then a blended place for 4.

**Pause, steps, seeks, upscaling:**
- Paused, after six frame steps forward and three back, and after an exact
  seek while paused, the bar on screen is one sharp bar (48 px, as without
  blending), at the place of the frame mpv reports. Six steps moved it by six
  frames, and the seek landed on frame 480.
- A seek while playing dropped nothing. Switching blending on during playback
  (the page's own `set interpolation yes`) takes effect at once.
- Anime4K CNN x2 M (an upscaling shader, ROADMAP 38) with blending: no frame
  dropped or delayed, GPU 2.2 → 3.0 %, paused and stepped frames identical to
  those without blending. The texture-saving hooks of the known issue were not
  hit by it.
- HDR10 at 4K: the same.

### V2-35. Frame generation: 24 → 60 with new frames between the film's own (measured 2026-12-22; being built)

**Size: large. One design for every platform and maker.**

Unlike V2-22, which blends the film's own frames to even out the cadence, this draws frames that were not in the
film, as SVP, RIFE or a television's "smooth motion" do. Off by default, a choice of the viewer.

**The design: a network finds the motion on a small copy, a shader moves the finished picture.**

1. The film's frame goes through the upscaler that is on (AnimeJaNai, a driver's, or none), 24 times a second.
   The shader modes (ArtCNN, Anime4K) are not among these: mpv draws them after every filter, so they enlarge the
   generated frames too, at the display's rate, and the flow then warps frames of the source's size.
2. RIFE 4.22-lite sees a 1280×720 copy of the frames *as they arrive*, enlarged or not, once for each pair, at t = 0.5,
   and gives its flow and mask, not its picture. A copy of the source from before the upscaler would be 0.2 dB better
   (25.40 against 25.19 dB over 12 pairs, nearly all of it one pair), and not worth a tie to each upscaler: this way
   a driver's upscaler, which passes on only the enlarged frame, needs nothing of its own.
3. For each output time t the flow is scaled (to the first frame by t / 0.5, to the second by (1 − t) / 0.5, the mask
   m becomes m(1 − t) / (m(1 − t) + (1 − m)t)), enlarged (its values are in pixels
   of the small copy, so they are multiplied by the ratio of the sizes as well), and a shader warps and blends the two enlarged frames
   (Catmull-Rom, clamped; 4:2:0 10-bit planes, flow RGBA16F, mask R16F).
   At t = 0 and t = 1 nothing is computed: the film's own frame goes out as it is.

So the heavy network of V2-45 runs for the film's frames only, a 4K source costs what a 1080p one does, and a higher
display rate costs almost nothing more. The generation goes *after* the upscaler, the opposite of the plan of
2026-12-14. RIFE is MIT and this model has 4.9 M parameters, about 10 MB in fp16.

**Speed**, 1080p to 4K, each beside the network that enlarges. These are benches: no decoding and no display.

| | M3 Max, AnimeJaNai Performance | RTX 5080, AnimeJaNai Balanced |
|---|---|---|
| One run of the network at 720p | 8–11 ms (Metal) | 6.6 ms (DirectML) |
| One 4K warp | 0.6 ms | 0.25 ms |
| 24 → 60 | keeps up | 1.89× real time |
| 24 → 120 | the network's part keeps up (20 ms a film frame at the median, 45 at p95, of 41.7, over two minutes with no backlog); the warps were timed apart | 1.84× |
| Power, 24 → 60 (without generation) | about 56 W for the whole Mac, warps not included (39 W) | 151 W for the card (139 W) |

On the RTX 5080, RTX Video Super Resolution 24 times a second and then this: 3.27× and 3.16×. A 4K source without an
upscaler: 5.3× and 5.0×, the shrinking to 720p not included.

**Quality**, PSNR of a generated 4K frame against the real one, enlarged by AnimeJaNai. The machines used other clips and
their columns do not compare.

| | Television animation, one episode (Mac) | Drawn film (PC) |
|---|---|---|
| Generate at 1080p, enlarge every frame | 34.5 | 37.9 |
| Motion at 1080p, warp the enlarged frames | 34.4 | 37.9 |
| Blending | 26.9 | 29.3 |
| NVIDIA's `fruc_vulkan` in place of RIFE | | 37.7, but torn, comb-like edges by eye |

- **720p for the network is within about 0.7 dB of 1080p**; 540p loses 1 to 1.4 dB and is the step
  down for a slow machine; 360p wobbles on the PC's clips.
- **One run for a pair is as good as one for each output time**: within 0.3 dB on three television episodes, a third of
  the way between frames three apart.
- 4.22-lite, 4.25 and 4.26 are alike; 4.25-lite is a little behind.

**Held drawings.** In ten minutes of each of three television episodes 40–58 % of neighboring frames were one drawing.
Generation between neighbors therefore moves, stops and moves. Spreading the movement over the hold was built and
compared on longer and livelier scenes: no difference the owner could see, apart from backgrounds, which move more
evenly *without* it. So a held drawing is held, and nothing looks further than the next frame (2026-12-22).

**What tells a hold and a cut is the flow itself**, without a detector of its own:
- *Held*: less than 2 % of the picture's blocks move by over 0.3 px (0.02–0.04 px on holds, over 1 on movement).
  Comparing pixels fails on episodes with grain.
- *A cut*, of the pairs that are not held: once the two frames are moved to where they meet, their edges do not agree (the correlation of the light's
  gradients over blocks of 4 by 4 pixels, a gradient held to 0.125 so that a lamp does not outweigh a dark room).
  Under 0.2 is a cut and over 0.6 is not, whatever the light does; between them the older rule decides: the two differ
  by over 0.1 in more than 30 % of the picture, or in 10 % with histograms more than a quarter apart. It decides too where one of the two has no edges at all.
  Alone, that rule missed cuts between dark
  shots, where hardly anything differs by 0.1, and stopped at flashes and fades, whose edges stay in place.
  Measured 2026-12-23 with `motion-lab --judge` on two-minute pieces of a dark series (SDR, and HDR10 with its PQ codes cut to 8 bits, which is what the lab reads), three animation
  episodes and an older television one: the values fall into two heaps, cuts under 0.2 and nearly all movement over
  0.4 (fire and fast drawn poses are the rest). In six minutes of the dark series it stops at 24 pairs the older rule
  drew through, nearly all of them cuts by eye; in the animation and the television episode at none to four a piece.
  Flashes that used to stand still are drawn, clean by eye.
- *Black in both frames is left out of the counting.* With a letterbox inside the picture the older rule missed ten more
  cuts in two minutes; now the same film with bars and without is judged alike, pair for pair.
- A melted figure on a still background passes all of it: that is not solved.

**Traps.**
- **RIFE's own `scale` parameter moves a still picture** by 0.1–0.7 px at 1080p, so a quiet scene shimmers. Give the
  network a smaller picture at scale 1 instead.
- **Two DirectML sessions of ONNX Runtime made at the same moment** crashed 11 starts of 70; one after another, none of
  115. One device and one queue with the stages in turn is as fast as two queues. Whatever a recorded D3D12 command
  list uses has to outlive it.
- **The last block's features must not be exported or computed**, and the full-size fp32 concatenations are what a
  plain export spends its time on: RIFE 4.26 at 1080p is 72 ms a frame on the M3 Max through ncnn and 20 ms with
  convolutions from the system and the rest as Metal kernels.
- Latency: a film frame of look-ahead and the work itself (22 ms on the RTX 5080).

**The shape in the player.** A libmpv filter of its own, `fpmotion` (`patches/mpv-fphost.diff`, beside V2-45's `fphost`),
the last of the chain, so the new frames are in mpv's timeline and seeks, subtitles and audio sync stay mpv's. The engine
is `src-skathi/neural/src/motion`. The rate comes from the display (half of it above 150 Hz), at most twice the film's on
battery. On a pause only the film's own frames are given, and the first step forward after playing is an exact seek, so
steps land on the film's frames. One switch for every file; mpv's blending (V2-22) steps aside while it is in.

**Left behind.** `fruc_vulkan` (one maker, FFmpeg 9.1 and a D3D11–Vulkan bridge, worse edges); AMD's `frc_amf`
(doubles only); VideoToolbox's frame rate conversion (30 ms at 1080p, 0.59× at 4K, 8–9 s to start at a new size);
RIFE through ncnn; RIFE at 4K after the upscaler (corrupt on DirectML above about 4 megapixels, and too slow);
enlarging the generated frames too (0.83× with Balanced); TensorRT (a gigabyte, one maker, its terms).

**Steps.**
1. macOS: the network in MPSGraph, the rest in Metal, the filter, the switch. Written.
2. Windows: the same in DirectML and HLSL. Written, and measured in the player (below).
3. In the player: pacing on both machines, 24 → 48 on battery, weaker cards and an M1 or M2 before it is offered there.

**In the player on Windows** (2026-12-22): RTX 5080, a 4K display at 240 Hz, full screen, 24 → 120. mpv dropped no
frame in any case. "On time" is the pictures of a steady five seconds that stood for exactly the refreshes they were
due; most of the others are the film's own frames in fades, where nothing is drawn.

| | On time | Engine, a film frame | Card |
|---|--:|--:|--:|
| 1080p | 474 of 500 | 5 ms | 65 W (31 W without) |
| 1080p, AnimeJaNai Balanced | 599 of 600 | 21 ms | 165 W (135 W) |
| 1080p, RTX Video Super Resolution | 470 of 497 | 10 ms | 98 W (60 W) |
| 4K HDR10, no upscaler | 574 of 580 | 8 ms | 75 W (33 W) |
| 1080p, the host drawing at 120 Hz | 478 of 503 | 5 ms | |
| 1080p, AnimeJaNai Balanced, the same | 601 of 601 | 21 ms | |

- **RTX Video HDR hands over RGB**, which the filter does not take: it says `format` and the film's frames pass.
- **A drawn frame has to say everything the film's own beside it says**, its alpha included: mpv set its output up anew
  at each change between the two, up to 48 times a second.
- **Dolby Vision** (2026-12-23, a 2160p WEB-DL in profile 8.1 over HDR10): mpv marks such frames with Dolby Vision's
  own color system, which `describe()` had no case for, so the filter said `format`. Three answers were measured,
  the screen captured through Desktop Duplication (mpv's `screenshot window` falls back to a software picture in BT.709
  under the render API, without PQ or Dolby Vision), at six moments, to an SDR and an HDR target. Stripping Dolby
  Vision before the filter (`format=dolbyvision=no`) runs, but changes the film's own frames: 3–10 % darker to an HDR
  target and a dark interior 27 % darker, its shadows 19 % lighter to an SDR one (ΔE2000 0.5–0.9, 3 at the 99th
  percentile in shadows). Reading the base layer as it is signaled (`sys_orig`) and keeping the RPU on the drawn
  frames, which `wrap()` copies, gives the film's own frames bit for bit (12 of 12), every drawn frame with its RPU,
  no color of its own on a drawn one, and the same cost (5.9 ms a film frame, none dropped). That is what the filter
  does for profile 8. Profile 5, whose base is IPT, is refused as `dolbyvision`, and so is a frame with an enhancement
  layer (profile 7, `disable_residual_flag` clear): mpv adds the layer after every user filter, matched by time
  (`f_enhancement_pair.c`), so the drawn frames would go without it beside the film's own. A layer in a track of its own (a disc's two
  streams) never reaches the filter, and the RPU comes with it: the page keeps the filter out while a video track is
  `dependent` (`player.layeredVideo`). The reason reaches the host
  in `mpv_fp_frame.refused`, so the menu names it.
- **A cut was drawn through** in the same film, four frames a blend of both scenes: a cut between dark shots, which
  the edges tell since 2026-12-23 (above).
- **Windows' counter of a process's memory on the card is no witness here.** It grew with every round of the filter,
  where neither Direct3D's own figure (32 rounds) nor the driver's (21 rounds in the player) moved.

**Open.** AMD, Intel, and everything slower than the two test machines. HDR through the network. Whether generated
frames being a little softer than the film's shows as pulsing. RTX Video HDR in the chain. Why the AnimeJaNai engine
once called the M3 Max too slow right after two idle minutes (seen once, in the bench).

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

### V2-41. A drag that shows the film on any file (done in the page, 2026-12-21; Windows not measured)

**The fault.** Whether an exact seek is dear on a file was timed to the return of mpv's command, and mpv returns it at
once (0.1 to 0.6 ms, the frame 2.3 to 2.8 s later on 2160p HEVC with a keyframe every 12 s). So every file counted as
quick, and on such a file a drag asked for exact frames that never came in time: in the player, a drag of 1.5 s and one
of 3 s showed **no new picture at all**.

**Done.** The seek is timed to its frame (`seek-cost.ts`), for files on this disk; and a drag that runs fast through
the film shows keyframes on every file, exact frames again as it calms, and the exact one at rest and on release.
Measured in the player on macOS (M3 Max, `kdrag`, 0.2 to 0.6 of the film, pictures in the drag before and after):

| clip | 1.5 s | 3 s | back, 1.5 s |
|---|--:|--:|--:|
| 1080p H.264, a keyframe every 3 s | 16 → 44 | 33 → 74 | 17 → 43 |
| 2160p HEVC, a keyframe every 12 s | 0 → 14 | 0 → 41 | 0 → 22 |

Left: the same on Windows, and the wheel's scrub, which keeps exact frames on a quick file.

### V2-42. A scrub engine of our own on macOS (in the player, 2026-12-21)

**The aim: the picture follows the pointer.** mpv answers a seek with one frame and shows nothing of what it decoded on
the way. An engine that reads the file itself, keeps the system's decoder busy with several packets at once, and shows
every picture nearer to the pointer than the one on screen can change the picture at every refresh of the display.
mpv stays the player: the engine works while a gesture runs, and the frame that stays is mpv's.

**Built** (`src-skathi/scrub/`, a crate of its own): the file as a window of packets in decode
order through FFmpeg's demuxers, VideoToolbox asynchronously, one thread that follows the playhead. H.264 and HEVC in
MP4 and MKV. `scrub-lab FILE` measures it without a window.

| M3 Max, 120 Hz clock | aim | 1080p H.264 | 2160p HEVC | 2160p HEVC, keyframe every 12 s |
|---|--:|--:|--:|--:|
| Jump: some picture | 10 ms | 6 to 7 ms | 6 to 8 ms | 6 to 8 ms |
| Jump: the exact one | 30 to 50 ms; 200 for a 12 s group | 26 ms | 52 ms | 209 to 214 ms |
| Drag forward, pictures a second | every refresh | 120 | 117 to 120 | 119 to 120 |
| Drag forward, longest freeze | 35 ms | 11 to 16 ms | 10 to 41 ms | 10 to 20 ms |
| Drag back, pictures a second | 60 | 76 | 66 to 69 | 35 (freeze 217 ms) |
| Memory while dragging | 100 MB | 77 MB | 104 MB | 192 MB |

The times of a jump are medians: the slowest exact one on the last clip took 377 ms.
The memory is mostly the system allocator's cache of large blocks: with `MallocLargeCache=0` the last column is 58 MB, and
6 MB at rest.

For comparison mpv, hardware decoding, one seek at a time: a jump 145, 103 and 1400 ms, 8 to 10 exact pictures a second
or 27 to 29 keyframes. The exact picture was the right one at 48 of 48 places held against `ffprobe`.

**In the player** (`src/macos/scrub.rs`, `scrub_look.rs`, `scrub.m`; the page's `scrub-engine.ts`): the seekbar's drag and
click, the wheel's scrub and the seek keys over a local file. The pictures go into the drawable mpv's frames go into, through our own
Metal pass, so the glass and a resize need nothing of their own. mpv is sent one exact seek, where the gesture rests or
ends, and has the layer back with the first frame it decoded after it.

*The colors* are held against mpv's own frames by `--scrub-selftest`, as the mean difference in levels of 255: 0.2 to 0.6 for
BT.709 (8 and 10 bits, 4:2:2, full range, rotated, cropped, 2160p, with the system's curve, with the viewer's picture
settings), 0.3 for BT.601 material inside BT.709's gamut, 0.05 to 0.9 for HDR10. The fully saturated BT.601 color
bars, which lie outside that gamut, differ by 5 to 8: mpv maps them back perceptually, the pass clips.

*In the window*, every presented frame's number read back (M3 Max, 120 Hz, a drag of 1.5 s forward and of 3 s back):

| | Different pictures a second, by mpv | by the engine | Longest time on one picture, by mpv | by the engine |
|---|--:|--:|--:|--:|
| 1080p60 H.264, forward | 9 | 119 | 144 ms | 10 ms |
| 1080p60 H.264, back | 4 | 63 | 346 ms | 74 ms |
| 2160p24 HEVC, keyframe every 12 s, forward | 3 | 120 | 393 ms | 9 ms |
| 2160p24 HEVC, keyframe every 12 s, back | 1 | 47 | 1001 ms | 238 ms |

The same 2160p film in HDR10: 121 forward, 10 ms. mpv's column is with V2-41's keyframes. At none of the releases, clicks and
turns of the wheel recorded did a frame from before the gesture come back.

*The seek keys* (2026-12-21): a press shows the exact picture and none on the way, and playback goes on until mpv has landed; a digit is a
click. A key held down is a scrub, paused until its release, which sends mpv one seek. The first press over a film goes
to mpv while the engine opens (3 to 15 ms). Measured as above, a repeat every 50 ms:

| | A press to its picture, by mpv | by the engine | Held forward, different pictures a second, by mpv | by the engine |
|---|--:|--:|--:|--:|
| 1080p60 H.264 | 70 to 220 ms, the film's first 390 | 15 to 120 ms, the first 75 to 150 | 6 | 77 |
| 2160p24 HEVC, keyframe every 12 s | 50 ms to a keyframe up to 11 s away | 10 to 360 ms to the exact one | none | 103 |

On the second film the exact picture then stands until mpv is there, a second or so, where the keyframe played on at once.

**Left to mpv, as before**: HLG (mpv turns it into PQ by a curve of its own for the target's peak), HDR drawn as SDR, Dolby
Vision, a video filter, an ICC profile, a tagged gamma other than BT.1886; links, torrents, casting; codecs and
containers the engine does not take. mpv's own subtitles and OSD are away while the engine's pictures are up.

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

The third model of the anime mode ("Best"). ROADMAP 42 has the license, which is why nothing of it is in the installer.

**What was compared.** Ten networks on animation of our own cutting (a 4K film made smaller, so that the truth is known, and
television episodes): ArtCNN C4F16, C4F32, R8F64; Ani4K v2 Compact and UltraCompact; AnimeSharp V4 Fast; AnimeJaNai HD V3.1
Balanced and Performance, SD V1 beta; against Lanczos and Anime4K. By PSNR and SSIM they are within a decibel of each other and
the numbers do not choose. By eye on television animation the two HD AnimeJaNai networks are plainly ahead: thin, clean lines
where the others leave them soft or keep the compression's dirt. Performance is hard to tell from Balanced at half the cost.
The SD one is for sources under 1280×720, as its author uses it.

**No inference runtime.** The networks are chains of a dozen kinds of step, so `src-skathi/neural` reads the author's file
itself and hands the system what it runs: on macOS a CoreML package written on the viewer's machine, on Windows a DirectML
graph. ONNX Runtime was within 3 % of that graph, and is a 17 MB library to download beside another of 18.

**What a frame costs**, milliseconds, 1080p to 4K, the network alone:

| | Performance | Balanced |
|---|---|---|
| M3 Max, neural engine | 42.6 | 86.3 |
| M3 Max, GPU | 43.8 | 90 |
| M3 Max, both, every frame to whichever is free | 22.7 | 45.7 |
| RTX 5080, DirectML | 7.8 | 13.4 |

24 frames a second leave 41.7. So a Mac plays 1080p with both engines at work, which is why the filter is asynchronous and
ordered; 720p fits the neural engine alone. The player times the networks on the viewer's machine when a film opens and takes
the best one that fits, watches the time while it plays, and gives the picture back to the fast model when none does.

**What was tried and left out.** Reusing the last picture for a held drawing (television animation is drawn on twos and threes):
the frames differ by the compression's noise, and only 1 to 7 % were within one level of the frame before, so it would hardly
ever have acted. TensorRT: a gigabyte for one maker's cards.

**Open:** a filter of the viewer's own after ours (`vf` in mpv.conf) that moves timestamps or mixes frames may show, for a
frame after a seek, the picture that stands in for the ones the seek drops; HDR; sources over 1080p; what it costs on battery, and whether the player should ask.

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

### V2-37. Watching a local file together: the player sends it to the room (planned, 2026-12-15; built, 2026-12-20)

**Asked for by the owner, 2026-12-15. Size: large.**

A torrent or a link opens for everyone in a room by itself. A file on somebody's disk does not: today only enough to
recognize a copy travels ([watch-together.md](watch-together.md), "Identifying what is playing"), and each guest has
to get the film some other way first. With this item the person who has the file presses "Share with the room", the
guests accept, and it starts playing for them while it is still arriving.

**The shape: the torrent engine over direct connections.** The room's state goes through the relay exactly as now.
The film goes from player to player and never through the relay. The viewer is never told about torrents.

- **The engine stays** (vendored librqbit): pieces fetched from the playhead, the buffer map, seeking into what has
  not arrived, resuming, and guests passing on to each other what they already have, so the sender's connection is not
  the only source. A torrent is made from the file on the sender's machine and lives in the room only.
- **It is not a public torrent.** No DHT, no trackers, no local discovery, the private flag set, and peers only from
  the room. `create_torrent_file.rs` writes `private: false` today, and what the engine's peer exchange does for a
  private torrent has to be checked. The metainfo carries random data of its own, so its info hash never matches a
  public release of the same file. A connection is accepted only from a member of the room, proved with a secret
  from the room rather than by knowing the hash, and the relay is not given that secret.
- **The connections are made directly between homes.** Two routes to compare. First, UDP hole punching on the engine's
  own uTP socket, with the members' outside addresses found through STUN and exchanged over the relay: the smallest
  change, since the engine already speaks uTP and takes peers by address. Second, a QUIC or WebRTC data channel handed
  to the engine as a byte stream, which its peer connections already are inside (`BoxAsyncReadVectored`,
  `BoxAsyncWrite`): more code, and encryption and the harder networks come with it.
- **Encrypted between the players**, with keys the relay cannot read. The engine's own obfuscation (MSE) is not that.

**Asked before anything is sent.** A dialog of its own, not a line in the settings, on both sides and for each share.
Nothing is hashed, announced or connected until it is accepted, and closing it is a no.

- *The sender* sees the file's name and size, who is in the room now, and that: the file itself is sent to everyone in
  the room, including those who join later while it is shared; guests keep what they received until it is cleared, and
  stopping does not take it back; guests see the sender's IP address, and the sender theirs; it uses the upload, with
  an estimate per guest; they have the right to share this file with these people. The button names the action ("Share
  with 3 people"). The last point is a checkbox, never ticked in advance.
- *A guest* sees who offers what and how large it is, that the others in the room will see their IP address, that what
  arrives takes disk space and is passed on to the other guests while they watch, and may refuse: then they open a
  copy of their own, as now.
- "Do not ask again" is not offered for the sender. For somebody who joins later the sender is told by name and can
  stop. A file from a folder excluded from the history is asked about with that said in the dialog.

**Saying on whose side the problem is.** Each player reports its own links to the room, and the room's panel shows a
row per member with one state and, when it is bad, one cause with a name in it and what can be done:

| What is measured | What the row says |
|---|---|
| The sender's player is offline or asleep | Anna, who shares the film, is offline |
| The total leaving the sender is at its ceiling and several guests are short | Anna's upload is too slow for 3 people: 12 of 33 Mbit/s |
| One guest is short while the others get enough from the same sender | Boris's connection is slow: 4 of 11 Mbit/s |
| No direct connection between two members, though each connects to somebody else | Boris and Anna cannot connect directly; the film reaches Boris through Vera |
| A member connects to nobody, while at least two others connect to each other | Boris's network does not let direct connections through; a VPN, a proxy or a strict router may be why |
| Connecting failed, and no two members are connected to each other (always so when only two are in the room) | Boris and Anna cannot connect directly, with no side named; each player's own STUN check is shown to its viewer as advice ("your network changes its outside port for every connection") |
| Writing fails at the guest: no space | No space left on Boris's disk |
| Writing fails at the guest: anything else | Boris's player cannot write to its disk |
| The sender's file is not found | The file is no longer where it was on Anna's computer |
| The sender's file has another size or date than when it was shared | The file was changed on Anna's computer; it has to be shared again |
| The sender's file is there and cannot be read | Anna's player cannot read the file |
| The relay is lost and the film still arrives | The connection to the room is lost; the film goes on arriving |

The same table is the rule for the code: a cause is named only when the measurement tells the sides apart, and
otherwise the row says that the two cannot connect, without blaming either. While connecting, a row says which step
it is at (asking, connecting, receiving). Everybody sees the same rows; the member at fault sees the advice for them.
"Waiting for Boris" over the picture takes its reason from the same place. What the relay is told is the state and
the figures: no addresses in the panel, the log or an issue report. Addresses go to the other members only, and only
after both have accepted.

**Before it starts, the numbers.** The film's average bitrate (size ÷ duration) times the number of guests against the
sender's measured upload, best and worst case, because guests pass pieces on. When it does not fit, the player says so
and offers to let the guests download first and start when there is enough ("ready in about 12 minutes").

**Limits accepted.** Some pairs of homes will not connect without a server in the middle; carrying the film through
one costs its traffic and is against "no media through the relay", so it is not part of this. With a proxy set, or
"past the VPN" chosen, the share follows the same setting as torrents and never goes around it. The whole file is
hashed before the first byte is sent: how long that takes on a hard disk is to be measured, and pieces may have to be
hashed as they are asked for.

**The law.** Anti-piracy firms find people by joining public swarms and writing down the addresses there; a share
that is in no tracker and no DHT gives them nothing to join. That is about being found, not about being allowed. In
Germany making a work available is the rightholder's when it is to the *public*, and the public is whoever is not
connected to the others by personal relations (UrhG § 15(3)); the private-copy exception (§ 53(1)) does not cover a
copy made from an obviously unlawful source. So a few friends and a room whose code was posted on a forum are two
different cases. Hence: no list of shared films or of rooms, no links that open a share without the sender's knowledge,
a small limit on the number of guests (eight to begin with), and the sender's confirmation above. A lawyer's reading
of the dialog's wording, and of what the project itself answers for, before this is in a release.

**First: a prototype, no interface.** Two players in two homes, one file, both routes above. It answers how many pairs
of networks connect (a home router, a phone's hotspot, a VPN, a provider's shared address), the speed against the
sender's upload, whether seeking stays usable, and whether the engine can stay. The rest is sized after it.

**The prototype (2026-12-20): `src-skathi/share`**, a crate of its own with a program, `share-lab` (its README says how
to run it at two homes). What it has settled, on a Mac, a
Windows PC and imagined lines and routers:

- **The engine stays, behind loopback.** Each member is a port on 127.0.0.1 to it, and what it sends there leaves over
  that member's QUIC connection. So the share's session has no socket the outside can reach, no DHT, no tracker and no
  local discovery, and the vendored crate changed by one word (`vendor/README.md`). It is a second session beside the
  player's: every switch is the other way round, uploading first of all.
- **The second route: QUIC.** Hole punching is the same for both, as both are UDP from one port, so they differ in what
  comes after. Speeds over an imagined line with a 150 ms queue (`cargo run --release --example line`), Mbit/s:

  | Line | QUIC, BBR | QUIC, Cubic | the engine's uTP |
  |---|---|---|---|
  | 20 Mbit/s, 30 ms | 18.6 | 19.4 | 14.0 |
  | 20 Mbit/s, 30 ms, 1 % lost | 17.9 | 5.6 | 4.9 |
  | 50 Mbit/s, 100 ms | 42.3 | 46.2 | 40.5 |
  | 50 Mbit/s, 100 ms, 0.3 % lost | 41.4 | 5.3 | 4.1 |
  | 20 Mbit/s, 200 ms, 1 % lost | 16.3 | 1.8 | 0.6 |

  uTP would also need a patched socket for STUN and an encryption of our own on top. QUIC brings TLS 1.3.
- **Seeking is usable.** Where the line carries the film (8 Mbit/s over 10, 20 and 50; 15 over 20), the picture starts
  0.6 to 3.9 s after a seek into what has not arrived, and did not stall in the 5 s watched after each.
- **Which routers connect**, imagined (`tests/nat.rs`, every pair): all of them, except one that picks a port for every
  destination (a provider's shared address, some hotspots) against another such or against an ordinary home router, and
  except closed UDP. How common those pairs are is what only real homes can say.
- **A Mac and a Windows PC in one home** (a Wi-Fi Mac, a wired PC), a 1 GB file each way through the public relay:
  linked in about half a second, both copies the same as the originals. To the Mac 355 to 424 Mbit/s, to the PC 92 to
  205. A film of 40 Mbit/s started 0.3 to 0.8 s after a seek and never stalled. They met inside the home, so this says nothing
  about the routers.
- **A phone's hotspot and a home** (the Mac on mobile data, the Windows PC on its wired router): ten links of ten, none
  refused, seven with the Mac sending and three with the PC, though the mobile network picks a port for every
  destination. So this home router is less strict than the imagined one, and others may not be. Linked in 0.5 to
  1.2 s, 41 to 91 ms there and back. A 100 MB file arrived whole: a film of 12 Mbit/s started 1 s after it was asked
  for, 1.3 and 1.6 s after a seek, without a stall, and the rest came at 19 Mbit/s with dips to 10. One mobile
  provider and one router, back to back; the PC had no firewall rule for the program.
- **Hashing is not the wait it was feared to be** on an SSD: a 1 GB file still in memory hashed at about 4 GB/s, so there the disk sets the
  speed. A hard disk is still to be measured. The engine's own second hashing is avoided.
- **The relay cannot read the offers or stand in the middle** if the invitation carries a secret the relay is not told.
  A room's code alone cannot do that, as the relay knows it. So a share needs an invitation *link* with the secret in
  its fragment, or its guests have to be told that the relay is trusted. **Decided by the owner, 2026-12-20:** the first
  version goes by the room's code alone and trusts the relay. So the key is made from the code, and the film is
  encrypted against everybody but the relay: where this item says that the relay cannot read the keys or is not given
  the secret, that is V2-40's. The dialogs and the privacy text say so in plain words: whoever runs the relay could see
  the members' addresses and, by putting itself between them, the film.

**Built (2026-12-20): in the player.** The button and both dialogs, the rows, the host's module, `signal` on both relays
(they have to be deployed before anybody sees the button). Between two players on one Mac a film of 344 MB and 24 Mbit/s
plays in step while it arrives; the sender stopping part of the way and sharing again works. What differs from the plan:

- What a guest receives is temporary: it goes when the share ends or the player quits, rather than staying until it is
  cleared. Keeping it ("save the film") would be a button of its own.
- A file from a folder excluded from the history is not offered at all: the room is not told its name, so there is
  nothing the question could name.
- The sender is told what each person needs, and for everyone at once, but not what their upload can carry: nothing
  measures it beforehand. "Download first" is not there; a guest who is short is said to be, and the room waits.

A Mac sending to a Windows PC in one home: the same film at about 149 Mbit/s; a Windows PC sending to itself plays in step
within two frames.

**Left.** The same between two homes through the player itself; asking the router for a port (UPnP,
NAT-PMP, PCP) for the pairs that fail; a lawyer's reading of the dialogs (above).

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

**Closed: PR #213 took its reason away.** The numbers below are from before that change, when the peers beyond the
window went back to the file's start. Now the queue behind the window goes on from the stream's position, so for one
stream on one file the window's size only moves the file's first and last pieces, which are asked for right behind it;
the rest come in the same order. Measured on the same Ubuntu
ISO with `stream_bench`, 32 against 128 MiB, four alternated runs each: checked past the seek point in the minute
after it 1812, 2078, 2587, 2606 MiB against 2182, 2451, 2598, 2629; resumed after 3.4, 5.3, 6.1, 10.5 s against 3.0,
3.1, 6.3, 11.2 s. No difference beyond the swarm's own spread. What the window's size did still decide was a season:
past it, peers went to an earlier episode left half watched. That was the order of the files, and it is fixed there
(a streamed file comes first, `vendor/README.md`). What follows is the plan as it stood.

**Size: small to medium.** From a measured report, #201.

Each open stream asks the swarm first for a fixed window from where it reads (`PER_STREAM_BUF_DEFAULT`, 32 MiB, in
the vendored `librqbit/src/torrent_state/streaming.rs`). After a seek into a part not yet downloaded that window is
only a few dozen pieces, and on a wide swarm it held the region being watched back: in the minute after a seek a
128 MiB window fetched 1.2–4× more of the data needed than 32 MiB did, in every pair measured (the official Ubuntu
ISO, 45–50 peers, a harness reading the way mpv does). From the start of the file there was no consistent difference,
and on a narrow swarm slower than the film's bitrate none at all. The other half of that report, the queue behind the
window going on from the stream's position instead of the file's start, is done (PR #213).

**What it would do.** Size the window in seconds of the file: about 60 s of its average bitrate (size ÷ duration),
clamped to 32–256 MiB, perhaps no fewer than a couple of pieces per connected peer. A heavy 4K file then gets
hundreds of MiB, a light 720p one stays small, and it stays under what mpv's demuxer already asks for ahead. The
duration comes from mpv once the file is open; until then, the default.

**Optional, and only if a control is wanted at all:** a "Buffer ahead" choice in seconds with Auto as the default,
never in megabytes, saying that it does not make a release slower than its bitrate play smoothly.

**Open.** Measured with a harness and an ISO, two runs per cell: the direction after a seek is steady, the exact
numbers are not. A run with mpv and a film on a wide swarm decides the clamp.

### V2-28. The system's own video upscalers and RTX Video HDR (in the page and both hosts, 2026-12-10; Intel unverified)

Graphics drivers and the system carry upscalers trained for video, beside the shaders of ROADMAP 38. They are choices
in the "Upscaling" row of the Picture submenu, each listed only on a machine that has it (`systemUpscalers`), and
they replace the shaders rather than add to them: choosing one empties the shader list.

- **The grain filter after a driver upscaler** ("Reduce grain", under the RTX and Intel modes; the player's switch,
  for every file): `nlmeans.glsl` as the one shader in the list while such an upscaler really enlarges the picture.
  Measured on an RTX 5080 with a grainy 400-line episode at 4K: RTX alone tripled the noise of a flat wall (0.33 to
  0.97), the shader after it left 0.64 with fine detail intact, +7 W, no late frame. Rejected by the same run: its
  temporal variant (0.57, twice the board's power), any CPU filter before the upscaler (0.90-0.95, waxy faces; CPU
  nlmeans is not real time), mpv's deband (no effect on grain). With RTX Video HDR the filter hands over RGB, which
  the stock file never hooks (it loaded and did nothing), so a copy hooked on `RGB` goes in instead: 0.486 to 0.310
  on the converted picture, patches within 1 % in nits, +14 W. First compile on a machine: a 0.5 s freeze. Not
  measured: Intel, Apple's scaler, other kinds of grain.
  **Switched off on 2026-12-10** (the owner, after beta.89): on real viewing it smears the picture far more than the
  flat-wall number suggested, so the switch is gone from the panel and the shader is never sent (`DENOISE_ENABLED`);
  the code, the shaders and the stored choice stay.
- **Grain without the blur (to research).** What could take the grain the driver upscaler sharpens without taking the
  detail with it, to replace the switched-off filter: grain-aware or detail-preserving denoisers as shaders after the
  upscaler (lighter nlmeans settings, a guided or bilateral filter, a luma-only pass, a strength scale in the panel);
  neural ones trained for it (ArtCNN's denoising variants, other small video-denoise CNNs) and their cost at 4K;
  denoising *before* RTX on the GPU (the earlier test was CPU filters only); and film-grain synthesis in reverse —
  removing the grain and adding a finer one back. Each measured the way the first was (noise of a flat region, and
  now also detail: edges and textures on the same frames, plus a look at faces), on grainy, compressed and clean
  sources, before anything is offered again.

- **NVIDIA RTX Video Super Resolution** (Windows; measured on an RTX 5080, driver 610, a 4K display): mpv's
  `d3d11vpp` with `scaling-mode=nvidia` runs on our own D3D11 device with zero-copy d3d11va, and software-decoded
  frames are uploaded by mpv. With the driver's switch on, 52–65 % of a film frame's pixels and 18–26 % of an
  animation frame's differ from plain scaling; with it off the output is identical, and every driver call still
  answers success. It engages on sources from about 310 to 1440 lines high and up to 2560 wide (`RTX_SOURCE`), for
  an upscale only. Cost in fullscreen 4K, the player's 3D engine and board power, plain against upscaled: 480p24
  1.5 → 7.2 % and 39 → 48 W, 720p24 1.4 → 9.4 % and 38 → 49 W, 1080p24 1.5 → 16.2 % and 40 → 67 W, 1080p60 3.7 →
  30.3 % and 53 → 122 W; nothing dropped. The strength is the NVIDIA app's (System → Video → RTX Video
  Enhancements), not ours.
- **NVIDIA RTX Video HDR** (Windows, the same card, Windows HDR on): `d3d11vpp`'s `nvidia-true-hdr`, a switch of its
  own for every file, since it is not an upscaler and runs with any of them. An SDR 720p clip went from 200 to 360
  nits at the 99th percentile, peak 762; mpv labels the output PQ with a 1000-nit peak of its own, the driver's
  default peak being 650. About +1.4 W at 1080p24 alone; with the upscaler at 1080p60, 34.6 % of the 3D engine and
  7–10 delayed frames in 9 seconds. Put in only while the picture goes out as HDR: into an SDR output it halves the
  whites (200 → 100 nits).
  **Against a real grade** (a 4K series episode held twice, as an HDR release mastered at 1000 nits and as an SDR
  one, the same cut frame for frame; 14 frames, the output measured in nits): the converted picture is not the
  film's HDR. It is about 1.6 stops brighter than the grade on average, half of which the plain SDR picture already
  is on a desktop whose SDR white is 240 nits; shadows are lifted (the darkest pixels at 0.15 nits against 0.03),
  small highlights and white text burned into the picture go to the driver's peak (a window 653 nits against the
  grade's 317, credits 606–653 against 97–146). Hue and saturation hardly move, nothing pumps across a cut, and no
  banding shows. All of that is the driver's curve; its sliders in the NVIDIA app are the only control (peak 650
  by default, and the measured maximum follows it: 653 at 650, 1005 at 1000). So the menu says what it is — a
  brighter, more vivid SDR — and the interface's text counts a converted picture as HDR (`hdrPicture`), having
  been left at SDR white under 650-nit whites. Cost on a 4K24 file: 1.5 → 4.7 % of the 3D engine, +4 W, nothing
  dropped. mpv's filter labels the output with a 1000-nit peak whatever the driver's is; on a 1000-nit display
  that changes nothing, on a dimmer one mpv tone-maps the whole picture down for a peak that is not there (a
  600-nit target: the sky's median 92 → 75 nits). So the conversion goes in with a second labeled filter right
  after it, `@fpvppmax:format=max-luma=<peak>`, the peak being the NVIDIA app's setting as the host reads it from
  the driver's settings (`systemUpscalersActive`'s `rtxHdrPeak`; 650, the driver's default, where none is
  written). It comes and goes with `nvidia-true-hdr` and never stays without it. Measured on the same frames: on
  the 1000-nit display the picture is unchanged, and at a 600-nit target the sky's median is 89 nits again.
- **Intel Video Super Resolution** (Windows, Arc and recent integrated graphics): the same filter,
  `scaling-mode=intel`, offered when an Intel adapter accepts mpv's three calls. **Not verified on Intel hardware**:
  the test machine has none, and on an NVIDIA card those calls also answer success, so acceptance proves little.
  Needs a run on an Arc card or a recent integrated GPU before it is called working.
- **Apple VideoToolbox super resolution** (macOS 26, Apple silicon; prototyped 2026-12-09). The filter is ours,
  `vtsuperres` in version 2's libmpv (`src-skathi/patches/mpv-vtsuperres.diff`, measurements in that folder's
  README), on the low-latency scaler (`VTLowLatencySuperResolutionScalerConfiguration`): x2 only, 8-bit and 10-bit
  SDR 4:2:0 up to 960×960, no model to download, 2–3.5 ms a frame on an M3 Max with nothing dropped. The full
  `VTSuperResolutionScalerConfiguration` was measured and left out: x4 only on macOS 26.5, and 156 ms a frame at
  480p, 590 ms at 1080p. So the Apple choice serves SD sources (DVD, old episodes): 720p and HDR get no filter,
  and the row's note says why (`appleFits`, `upscale.apple_*`).

**What the measurements decided** (the code is `app/src/lib/upscale-plan.ts` and `upscale.svelte.ts`, the Windows
probe `src/windows/upscalers.rs`):

- **The scale is fitted to the display, once per file.** `d3d11vpp`'s `scale` is a fixed number and changing it
  rebuilds the chain (40–90 ms and a dropped frame; 190–270 ms when the driver's model loads or leaves), so it is
  the display's size over the source's, never past 3840×2160 and not below 1.25, and mpv's scaler brings the result
  to the window.
- **No output format is named, and only SDR sources are upscaled.** `format=x2bgr10` makes an SDR picture washed and
  violet while Windows HDR is on (the driver writes PQ into that format whatever it is asked); without it an HDR10
  picture the driver does not upscale comes out green.
- **Whether the driver really applies it is asked with pixels** (`systemUpscalersActive`): a test frame processed
  with and without each extension on a throw-away device, 0.1–0.4 s a call, asked when a mode is chosen and when the
  panel opens. `false` puts the way to the NVIDIA app's switch under the row; `null` (Windows HDR off, for the
  conversion) says nothing. The driver serves one playing video at a time, so while ours plays the probe's own frame
  is left alone, and the answer then falls back on the app's stored switch.
- **The anime mode has models** (the light Anime4K CNN and the generative GAN, which used to be a mode of its own,
  "Strong"): a second row under the mode, one choice for the whole player.

**Open.**
1. Intel, on Intel hardware.
2. The measuring bench (the same frames through each candidate on the render API, scored against a reference, plus
   a blind A/B): until it exists "is it better than the shaders" is an impression. It would also answer whether a
   720p source reduced to 960×540 for Apple's scaler beats ArtCNN on the whole frame.
3. HLG and Dolby Vision sources through `d3d11vpp`; several GPUs or displays; another application's video holding
   the driver's processor; a display whose peak is below 1000 nits (`format=max-luma=` from the driver's own peak
   was not tried); the interface text's level over a converted picture.
4. macOS: one rendering fault in mpv's `window` screenshot mode right after an exact seek while paused (the modes
   the player uses are right); loading on macOS 15 and on an Intel Mac checked by linkage only.
5. **Heavier networks stay for later**: the larger members of the shader families (ArtCNN C4F32, Anime4K's Restore
   and x4 GANs: 37–44 ms a frame at 1080p on an M3 Max) and Apple's full scaler (156–590 ms a frame) do not fit a
   frame today. They become a question with a faster path or as an offline pass, not as a row in this panel.

### V2-23. Convert for the TV (done on the host and the page, 2026-12-06; a real television and Windows open)

**The owner's decision: casting gets a video conversion rung**, against the line in `docs/casting.md` that there would
be none. The case is a renderer that lists AVI and cannot open XviD, and a Cast receiver that refuses MPEG-4 Part 2:
until now both ended in a refusal (or, through the DLNA fallback, in a promise of a "compatible copy" that nothing
made). The whole of it is in `docs/casting.md`, "Converting the picture (version 2)", and the rule in
`docs/rules/casting.md`.

**Decisions.**
- **Offered, never by itself**, by "Convert for the TV?" (why it does not play, what is converted, what it costs: full
  load, a temporary copy about the size of the film, the computer serving the television for the whole film). Escape and Cancel are "no"; neither button is the default.
- **H.264 High 8-bit 4:2:0 from a hardware encoder only.** No GPL encoder ships (libx264 is out); VideoToolbox on
  macOS; on Windows NVENC, QSV, AMF, then Media Foundation, the first that the bundled ffmpeg lists and that encodes
  two frames in a trial. **Up to 1080p, SDR, 8-bit**; HDR and 4K are refused with their own sentence.
- **Audio** encoded unless the conversion starts at zero (copied packets begin at the keyframe before the target, the
  picture at the target): HLS always AAC stereo, the DLNA TS copied from zero when it takes the codec.
- **No `-readrate`**: the encoder runs ahead as fast as it can, because the HLS restart rule and a renderer's buffer
  need it; a free-space check before the start and a watchdog (low disk, budget, 30 s without output) while it runs.
- **Cast: HLS written as the whole VOD** before the first frame (seekable at full length), 4 s segments on forced
  keyframes, the encoder restarted at a far seek. **DLNA: one growing MPEG-TS** from the playhead; a seek restarts it.
- **Starts at the local playhead**, and the DLNA fallback that Cast refuses too now ends the session honestly first.

**Measured** (this development Mac, VideoToolbox): 704×400 XviD at ~21–49× real time, 1080p MPEG-4 at ~9×, a restart
joining its neighbors up to ~41.5 ms apart (one frame at 23.976).

**Open.**
1. A real television playing both shapes: the Cast receiver over HLS, a DLNA renderer over the growing TS (the
   loopback receivers check requests, bytes and codecs, not a picture).
2. Windows: the four encoders and their arguments, on machines with each GPU — QSV's `-level 41`, AMF's
   `-forced_idr 1`, and whether Media Foundation makes a forced keyframe an IDR are from the documentation only. The
   code compiles the same on both systems (the choice is `cfg!`, not `#[cfg]`) except the free-space call, which was
   compiled for Windows alone; nothing of it has run on Windows.
3. The trim of the Windows FFmpeg ("One compact FFmpeg on Windows") must keep what this needs.
4. Not done: a DLNA stream-copy repair with `mpeg4_unpack_bframes` (packed B-frames are one reason a renderer that
   lists AVI fails on XviD); it would be cheaper than an encode, but nothing measured says which renderers it rescues.
5. Version 1 has none of this; what it would need is listed in the hand-over of this item, not done.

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
sent to a device. Depends on V2-10 (the cast session ported) and, for DLNA, on V2-23.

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

### V2-32. Skipping the opening and the credits without chapters (done, 2026-12-09; the on-screen check open)

Version 1's ROADMAP 46, the opening half of it. A file without chapters gets the same "Skip intro" button a named
chapter gets: a second after its first frames are up (it was four seconds after the open), the host fingerprints the first ten minutes of its sound and of a neighbor
from the queue (the next episode, or the previous one for the last) with Chromaprint's algorithm, and the longest
stretch the two share is the opening (`src-skathi/src/intro.rs`, `app/src/lib/skip-detect.svelte.ts`). The fingerprint is
`rusty-chromaprint`, a pure-Rust port (MIT), so nothing joins the bundled FFmpeg; the sound is decoded with the
FFmpeg already linked. Only whole files are compared: a local file, or a torrent's file once every byte has arrived,
because a file still downloading reads zeros in its holes (one episode measured with 73 MB of them, starting inside
the opening). Nothing leaves the machine.

**Measured** on two episodes of one season, a 750 MB AVI and a 10 GB 2160p MKV, a release build on Apple silicon:
0.6–1.0 s of one core to fingerprint ten minutes of one file (warm file cache), under a millisecond to match, 18 KB per
fingerprint, about 85 MB of memory at the peak. The opening came back as 4:59.5–6:33.5 where the picture says
4:57–6:42: the start within 3 s, the end ~9 s short, where a dub's voice-over over the title card stops matching. The
match held across two releases of the season (the AVI against the 2160p MKV, different encodes and dubs). Matched
pieces at the same alignment less than 30 s apart are one opening; under 20 s or over 240 s is none.

**Not yet.** The end snapped to the next black frame (`blackdetect`), which would take back the missing seconds. A
lone file whose folder holds its season but is not in the queue. (Fingerprints were kept in memory only then; they
are on disk since, `<cache>/intro/`, under the thumbnail cache's rules: a private file's stays in memory, a clear of
the cache removes them. A neighbor's has always been made with the file's own, so the next episode's is on disk
before it is opened; the search ahead makes it in the one case the file's own search did not, a next episode that
joined the queue after it.)

**The closing credits, by the picture** (`src-skathi/src/credits.rs`). In the season measured every episode's credits
run under different music, so the sound shares nothing at the end (pieces of 2–10 s). What they share is how they
look: text on black. Thirty seconds after a file opens (at once for a file opened in its last twelve minutes), keyframes are sampled backward from its end, one every 3 s,
downscaled to 320×180 gray, and a frame at least 93 % darker than level 40 whose background is one tone (85 % of it
within 8 levels of its median) is black; the credits are the last run of
such frames of at least 15 s, with up to 45 s of anything else allowed after them (a studio logo) and gaps under 8 s
inside (a card between two stretches). The subtitles then say whether somebody is still talking: the start moves past
the last line inside the run — embedded text tracks and the external files mpv loaded, every language — except a lone
final line (the translator's credit, which in the release measured sat at the same moment in three languages' tracks)
and lines that describe a sound (`[music playing]`, `♪`). The button is "Skip credits" leading to the next entry, as
on a last chapter of credits; without a different file next there is none.

**Measured**: four files, two series. Every one found where the frames say the credits start: 50:47 in two Silo
episodes (AVI with external subtitles; a 2160p HEVC MKV with six embedded tracks, one of them an SDH line
`["Come Talk To Me" playing]` at the very start of the credits), 61:22 in an episode of another series whose credits
are followed by two studio logos. Cost: 0.02–0.04 s for the AVI, 0.41–0.45 s for the 2160p files, one thread at the
thumbnail service's lower QoS. Walking the whole last ten minutes instead had cost the 2160p file 9.9 s of one core
(205 keyframes at ~48 ms each), which is why it walks backward and stops at the episode. A 92 GB remux with holes
kept the demuxer hunting through zeros for over ten minutes, which is why only whole files are read and the search
has a 15 s deadline and a cap of 300 keyframes. Not handled: credits over a picture, a scene after the credits longer
than 45 s, a scene on flat black (a text epilogue) running into the credits with no subtitles to separate them. A film's credits would be found
the same way when they are on black, but nothing offers a button for them (no next entry).

**A whole season, 2026-12-11** (twenty-three episodes of one series, AVI, no chapters, no subtitles, keyframes up to
12 s apart; the complaint was "the button comes and the skip does not take itself"). The picture rule as it stood
found the credits of sixteen: seven had none, because their credits run 25–30 s and a run is measured between
keyframes, so it came out under the 25 s minimum. Two of the sixteen began early, 17 s and 65 s, on a dark scene
before the credits (0.84–0.92 of its frames under level 40, some keyframes over 0.93): with the next file starting by
itself, the countdown would have cut the episode's last scene, and a viewer who stopped it got no second offer when
the real credits came. What tells the two apart is the background: a credits frame is one tone (0.93–1.00 of it
within 8 levels of its median), a dark scene is dark all over and flat nowhere (0.32–0.75). With that test and a 15 s
minimum all twenty-three are found, none early; the start is the first black keyframe, so up to one keyframe gap late.

**The skip that takes itself** (`app/src/lib/auto-skip.ts`, `endscreen.svelte.ts`). The countdown starts for an offer
the film played into: the place playback last landed (a file's start, a seek, a resumed position; mpv's
`playback-restart`, with a jump between two position reports as the net under it) is before the offer begins. It used
to ask instead whether the position was first met inside the offer's first two seconds, which no late offer passes: an
opening at 0:00 found a few seconds in, credits found after a torrent's file completes or after a resume near the
end, a next episode the folder gained during the credits, a menu closed over an opening. A late offer is shown from
where playback was when it was found, and a running countdown holds its offer up until it is taken. A report held up
by a busy interface counts as playback (what could have played on the wall clock since the last one), where a gap of
1.5 s between two reports used to be a seek and a refusal for the rest of the file. The next episode's opening is
found 45 s into this one, after its own searches, so its button is there from its first frame. `[skip]` lines in the
log say what was found, when an offer went up, and why it was or was not taken by itself.

**A torrent, studied and left**: nothing is searched until every byte is there, so on a first watch the opening is
usually missed and the credits usually are not (the file completes before the end; the late offer above covers a
completion during them). The opening needs only the first ten minutes of this file and of a neighbor, and episode
two onward has a whole neighbor, the previous episode. Reading this file's head from its sparse file is not safe (a
hole reads as zeros and the fingerprint of zeros is kept on disk); reading it through the streaming server, which
waits for a piece instead of returning zeros, would be, at the price of fetching ten minutes ahead of playback and of
a deadline that a slow swarm runs out. Not built.

## Presets

### V2-7. Presets: "close to VLC", "close to mpv", … (done)

**Where it stands (2026-12-12):** built (`lib/presets.ts`, `lib/presets.svelte.ts`, `src/players.rs`).
Frame Player, mpv, VLC (its own macOS keys), YouTube on both systems, MPC-HC on Windows, IINA on macOS;
a system shows only its own. Chosen in onboarding's "Your usual player" step (V2-9) and in Settings →
General. What a preset sets: the keys, the click and the double click, the wheel, the short and the long
seek step, and whether the volume goes past 100 %. Every value was read from the player's source on
that day (the files listed under "Rules"; YouTube's click and wheel are not on its page and are the
common knowledge). Not built: PotPlayer (to be checked against the program on a PC first), the
"changed from the preset" mark per row (the settings say how many settings and keys differ, and put
them all back), the volume step, resume and screenshot format.

**The layer without V2-3's file.** The keys are the hotkey table's defaults while a preset is chosen,
so the viewer's overrides stay on top of any preset; a behavior is the viewer's own where it differs
from the preset's value, and switching presets moves only what still has the old preset's value. So
the three layers hold without a settings file of their own; a value the viewer set by hand to exactly
the preset's own is not told apart from the preset's, and follows the next preset.

**Detecting the viewer's player** (`src/players.rs`, read only, never logged or sent): version 1's data
first (its card, this player's preset with version 1's values on top and the import); then the player
a `.mkv` or `.mp4` opens in now (LaunchServices; Windows' `UserChoice`); then the most particular one
installed (IINA, mpv, MPC-HC, VLC: VLC is often installed just in case). A card shows the icon the
player's own installation has, read from it at that moment: no other player's artwork ships with this
one.


A viewer coming from another player chooses a preset: once on first run
(V2-9), and at any time later in the settings. The preset sets the defaults
that player's users are used to. It is the second layer of V2-3, so the
viewer's own changes stay on top and survive switching presets.

**Prior art, and why we choose VS Code's model.**

- **IINA** ships its key sets as read-only `.conf` files: IINA, mpv, VLC and
  two Movist sets. Editing one means duplicating it first, and the copy no
  longer tracks the original.
- **VS Code** keeps one active keymap and stores the user's changes as a list
  of differences on top of it. "Changed from the preset" then means "has an
  override", and switching keymaps keeps the changes.

We follow VS Code.

**Decided (the owner, 2026-12-07):** a preset changes behavior only, never the layout (where the controls sit).

**A preset is more than keys.** What makes a player feel familiar:

- the wheel: volume or seeking;
- a single click on the picture: pause (MPC-HC, YouTube, probably PotPlayer)
  or nothing (mpv, VLC);
- seek and volume steps;
- maximum volume: mpv 130 %, VLC 125 %, IINA 100 %;
- resume position, playing the folder's next file, what happens at the end of
  a file;
- screenshot format.

**Platforms:**

| Preset | Windows | macOS | Notes |
|---|---|---|---|
| Frame Player | ✓ | ✓ | The built-in defaults; also what a version 1 viewer is migrated to |
| mpv | ✓ | ✓ | mpv binds no Cmd keys, so the app menu's Cmd shortcuts stay as they are |
| VLC | ✓ | ✓ | Two variants: VLC's own macOS defaults use Cmd chords and different keys for tracks and subtitle delay |
| YouTube | ✓ | ✓ | J/K/L, number keys seek to 0–90 % |
| MPC-HC / MPC-BE | ✓ | – | Ctrl and Alt chords; Ctrl+arrows collide with Mission Control on macOS |
| PotPlayer | ✓ | – | No official key list, see below |
| IINA, QuickTime | – | ✓ | Cmd chords would collide with MPC-style Ctrl bindings on Windows |

**Rules:**

- **Name them "close to …".** None of those players has exactly our set of
  actions. IINA's VLC set says the same in its header.
- **Keep physical keys.** mpv binds characters (`<`, `>`, `{`, `}`, `#`);
  we bind `e.code`. A preset translates them to Shift plus the US-layout
  physical key, the same convention as our key badges.
- **Our own actions.** An action the source player lacks keeps our default key
  if the preset leaves it free, and is otherwise unbound. It is never silently
  dropped from the editor.
- **Sources of truth:** mpv's `etc/input.conf`; VLC's `libvlc-module.c`
  (3.0.x); MPC-HC's `AppSettings.cpp`; IINA's `iina/config/*.conf`; YouTube's
  and Apple's help pages. **PotPlayer has no official list**, and the
  secondary sources disagree, for example on the speed-reset key. Check its
  preset against the program itself before shipping it.

### V2-8. Importing another player's configuration (considered)

Wanted later (the owner, 2026-12-12), now that V2-7 exists: onboarding's card for a player found on the
machine is where it would be offered.

The VS Code analog is "Migrate Keyboard Shortcuts from…". Read the viewer's
actual mpv `input.conf` / `mpv.conf`, or VLC's `vlcrc` hotkeys, and turn it
into overrides on top of the matching preset. Worth it only after V2-7 exists,
and only for the formats whose meaning is unambiguous.

## First run

### V2-9. The welcome screen (done)

**Where it stands (2026-12-12):** built (`Onboarding.svelte`, `onboarding-steps.ts`) in a shape of its own: the
look and the accent in one panel with the language as a control of it; the viewer's usual player (V2-7), a card per
preset with the players found on the machine first and version 1 at the head when its data is there, whose card
opens the import (built 2026-12-11 without the torrents: `docs/v2-beta-release.md`, "Migration", "Where it stands")
that runs at the last step's button; the habits people differ on, already as the chosen player has them; and what
to know before the first film. Four steps for everybody, version 1's viewers included (the owner, 2026-12-12: the
habits stay for them too). Not in it, against the plan below: file types (macOS has the default-app switch on the
last step), and the privacy step, which arrives with V2-24 and V2-25.

Shown once after installation, and again in a shorter form after a version
that adds a step.

**What triggers it.** An "onboarding done, version N" field in the settings
file (V2-3). Velopack's first-run hook only makes the screen appear immediately
after setup. It cannot be the trigger:

- a portable copy never runs an installer;
- a macOS copy dragged out of a disk image has no installer either;
- a version 1 viewer upgrading has run an installer before.

**Steps** (each skippable, each repeated in the settings sheet):

1. language;
2. theme, previewed live on a video frame (V2-5); arranging the control bar's
   buttons from here or as a step of its own is being researched (V2-11);
3. preset (V2-7);
4. file types: the player in Default apps on Windows, the handlers on macOS;
5. what leaves this machine (the catalog, the install count, crash reports,
   telemetry and what a report sends when the viewer sends one: V2-24 to V2-26),
   stated before any of it happens.

**A version 1 viewer** keeps their settings (V2-3 migration) and the
"Frame Player" preset. They see what is new and the theme choice, not the whole
setup again.

## Feedback and diagnostics

Three items asked for by the owner on 2026-12-07, one design: what goes wrong (V2-24), how the player is used
(V2-25), and what viewers say (V2-26). Each is a new path by which something leaves this machine, so each is another
privacy enforcement point (`docs/rules/sources-and-privacy.md` counts nine), each is stated in Settings beside its
switch, in the release notes and in the site's FAQ (the welcome screen's step 5, V2-9, is not built). Built: V2-26's sending and its
intake, V2-25's daily activity report, and V2-24's panics.

What they share:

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

**Done: a panic of the player's own code.** `src-skathi/src/crash.rs` writes it to `crashes/` in the data folder as it
happens and sends it at the next start to `/api/crash` (`site/activity/crash.ts`), which checks the shape, limits by the
day's salted address and by 500 a day in all, and hands it to Sentry with the DSN only it has. Without the `sentry`
crate: the report is the addresses on the stack and the libraries they are in, and the release uploads the executable's
symbols (`release-v2.yml`, "Symbols to Sentry"). The rule is in `docs/rules/sources-and-privacy.md`. The switch is in
Settings → About, on by default, and is the host's own, since a player that panics while starting never asks its page.
`FP_CRASH_TEST` (README) walks the whole road.

**Left, in this order:** native crashes (a prototype first), the page's errors, the library sets' symbols, the GPU and
its driver in the report (they matter for a native crash). The whole of it, as planned:

- **What is caught:** the Rust host's panics (`sentry` crate, its panic integration); native crashes in libmpv, FFmpeg,
  Skathi or the GPU driver, written as a minidump by an out-of-process handler (`crash-handler` + `minidumper`, or
  Crashpad), since a crashed process cannot send anything; the page's uncaught errors and rejections, which
  `console-log.ts` already collects, passed to the host and sent from there (the page has no network of its own to
  Sentry, and one sender means one redaction).
- **A minidump never leaves the machine.** It is a copy of the crashed process's memory: stacks, and with them
  whatever strings were on them, a file name or a title among them, which no redaction over text can find. At the
  next start the player reads it itself (`rust-minidump`) and sends only what a stack trace needs: per thread the
  instruction addresses, the crash reason and address, and the module list (name, version, debug id, load address
  and image size — with address-space randomization a library sits elsewhere on every run, and an address is placed
  in its module only by that range). No stack
  memory, no heap, no register values beyond the instruction pointer. Sentry symbolicates those addresses against
  the uploaded symbols. The dump file is deleted after it was read, sent or not. The handler is also told to write
  as little as it can (thread stacks only, no heap), so a dump that outlives a failed read holds less.
- **What goes with it:** version, OS and its version, GPU model and driver, the Skathi pin, the mpv/FFmpeg set's hash,
  and no log lines at first: the redaction needs the names only the crashed process knew (the file, the
  televisions), and they are gone with it. For the same reason a panic's message is sent only when it is a literal of
  the code, and otherwise its file and line alone. The project is set to drop IP addresses.
- **Symbols:** the release workflow (`release-v2.yml`) uploads the PDBs and dSYMs with `sentry-cli`, so a stack from
  a viewer's machine has names. The libmpv set's symbols are uploaded when the set is built.
- **Through our Worker, and the player holds no DSN.** A DSN is a write key, and Sentry's `tunnel` option alone
  does not hide it. So the player posts its events to the Worker without one; the Worker checks the shape (an event
  of the kinds above, the fields above, size caps), rate-limits by the day's salted address, and forwards to Sentry
  with the DSN it keeps as a secret. Anyone can still post to the Worker, but only events of our shape and at our
  rate. A blocked `sentry.io` does not lose crashes either.
- **Which Sentry (decided 2026-12-20):** sentry.io, the EU region. The free plan's 5,000 errors a month is enough for
  a beta, and its MCP server lets an agent read issues. A self-hosted GlitchTip (Sentry-compatible, no quota) stays
  the way out if the volume says otherwise.
- **The switch:** on by default, in betas and in releases (the owner, 2026-12-20). Told in Settings → About, the release
  notes and the site's FAQ, as the activity report is since its note left the home screen (the owner, 2026-12-21).
- **To measure:** a forced panic, a forced native crash (a null write in a test build's mpv callback) and a page error
  each arrive with symbols, and nothing in them names a file — checked with a file whose name is a marker string.

### V2-25. Usage telemetry, beyond the install count (the daily activity report done, 2026-12-20; the rest planned)

**Done: how many people use the player in a day, a week and a month.** At most one report in a UTC day of use, without
an identifier: the player says itself whether it is its first of the week and of the month, and the intake adds
(`src-skathi/src/activity.rs`, `site/activity/`, the rule in `docs/rules/sources-and-privacy.md`). Read with
`bun run activity` in `site/`. On by default, switched in Settings → About, which shows the last report as it was sent (the
owner, 2026-12-20). A note on the home screen told of it before the first report until the owner took it away for room
(2026-12-21). It is also version 2's installation count:
`first` is a new installation's first report. Version 1 gets none of this.

**Planned, below: what is used and how well it works**, which stays off until the viewer says yes.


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
- **The switch:** off until the viewer says yes in the welcome screen or Settings.

### V2-26. Bug reports and feature requests from the player (sending and the intake done, 2026-12-07; reading with agents planned)

Today a report becomes a GitHub issue: the link carries a title, and the viewer attaches the saved file by hand. That
needs a GitHub account and a public post, which is why most problems arrive as a sentence in a chat or not at all.

**In the player.** Help → "Report a problem" and "Suggest a feature": a text field, a kind, and for a problem the
redacted report already built (`ReportDialog`) as an attachment the viewer can read before sending, plus the id of
the last crash if there is one (V2-24). An optional email for an answer, stored apart from the report. A frame of the
film is never attached unless the viewer adds it, since it shows what was being watched. After sending: a short
reference the viewer can quote, and nothing else to do.

**Done (2026-12-07).** The report dialog has "Problem" and "Idea", a text field, an optional email and Send
(`ReportDialog.svelte`, `feedbackBody` in `report-text.ts`, `src-skathi/src/feedback.rs`); the GitHub issue stays as a
row below. The intake is `site/feedback/` behind the site's worker: gzip-compressed JSON, 2 MiB packed and 16 MiB
unpacked, ten a day per address by the day's salted hash, the body in R2, the index and the email in D1, read by the
owner with `bun run feedback` in `site/`; a Telegram bot tells the owner of each (2026-12-21). Not built yet: the crash id (V2-24 is not), the menu items in Help, the
digest and everything under "Reading it with agents".

**The intake.** `frameplayer.app/api/feedback` (the Worker): sizes capped (the text a few KB, the report 2 MB),
rate-limited by the day's salted address, the body stored as one JSON object in R2 with attachments beside it, an
index row in D1 (id, kind, version, OS, time, state). Nothing is published; a report reaches GitHub only when the
owner (or an agent with the owner's approval) files an issue from it, written anew rather than pasted.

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

**Where it stands (2026-12-09):** ported. Connecting, the LAN server, the session and the remote control run on
the host (`src-skathi/src/cast/`), with Convert for the TV (V2-23), the casting screen and the mini player while
casting (#99 to #154). A real television on Windows is the beta's check. The text below is what the item was.

Discovery was ported first: Google Cast and DLNA devices on the network are listed in
the cast menu. Connecting to a device, the LAN media server that feeds it, the
cast session and the remote-control rules (`docs/rules/casting.md`) are not:
picking a device is refused with a message. Porting them means the host side of
`src-tauri/src/{cast,dlna}/`, `airplay*.rs` and the LAN server, behind the same
page code version 1 uses. On Windows the server needs inbound connections, and a
newly run executable can get **Block** firewall rules for the Public profile, so
the installer or first run has to ask for an allow rule the way version 1's does.

### V2-29. A portable copy on Windows (done on the host and the page, 2026-12-10; the run on a PC open)

V2-2 promises the portable zip as "a second, equal download". Until this item
it was neither: `vpk pack` built `FramePlayer2-win-Portable.zip` on every
release, but it was not attached to the GitHub release, and a copy unpacked
onto a stick wrote its settings, history, logs and caches into the user's
profile, because `data_dir()` and `cache_dir()` (`src/commands.rs`) knew
nothing about where the executable was.

What is easier than in version 1: there is no WebView2 to install, the C++
runtime ships in the layout, and Velopack updates a portable folder as a whole,
so the "an update may not add a path" rule has nothing to guard.

What was decided (2026-12-10) and built:

1. **Where the state lives.** A portable copy is Velopack's own test
   (`locator.rs` in the 1.2.161 crate): the executable runs from `current\`,
   and the root holds `.portable` and `Update.exe`
   (`commands::portable_root`, read once). Its state, caches included, is
   `FramePlayer2-data` at the root, beside `current\`, which an update
   replaces. The name says whose it is, and it cannot be taken for version 1's
   `.data` when the zip is unpacked into a version 1 portable folder. Every
   path goes through `data_dir()` and `cache_dir()`: the logs, the preview
   verdicts, the torrents, mpv's shaders and Skathi's own storage among them.
2. **The file types, only when asked.** A portable copy registers nothing
   until the viewer turns on "Register this copy for video files" in Settings →
   General; off is the default, so a copy run from a stick leaves the machine
   as it found it (version 1's portable copy registers itself on its first
   start). Each of the three paths tells the two kinds of copy apart:
   Velopack's install hook never runs for a portable copy; its after-update
   hook re-registers one only when its registration is whole (a part left by
   an interrupted "off" is the page's to take back at the next start); and
   `shell::refresh()` at start leaves a portable copy alone. Registering is
   what an installation does: "Open with", Default apps, and the default only
   for a type nobody chose one for; Windows lets the viewer alone make it the
   default for the rest, through the "Open Settings" button beside it. The
   switch is the viewer's choice, saved in the folder, so it can always be
   taken back. What the registry says is read separately
   (`shell::ownership`: all, some or none of the ProgIds open this copy, "all"
   only with this executable's marker written; `register` and `unregister`
   both remove the marker first and `register` writes it last, so a run
   stopped part of the way is never taken for a whole registration, and the
   after-update hook never rewrites one the viewer was turning off; a marker
   that cannot be removed stops the take-back before anything else is
   touched, so the registration stays whole and the next start tries again).
   Every change, the start's repair included, runs in one queue in the order
   asked, the repair with the choice as it is when its turn comes. It is
   read on start, when General opens and when the window comes back to the
   front, and a read that began before a change does not overwrite that
   change's result. On but not held (another copy took the types) is said
   under the switch; the next start takes them back. The start finishes any
   partial state toward the saved choice.
   With an installed copy beside it, the last one to register holds the types,
   and an installed copy takes them back at its next start when a portable one
   let go of them. The ProgIds (`FramePlayer2.<ext>`) are shared by the two
   copies, so this holds for a type the viewer chose Frame Player 2 for in
   Windows Settings too: the choice names the ProgId, and the ProgId opens the
   copy that registered last. Turning the switch off puts back the defaults the
   player displaced in `Classes`, not a choice made in Windows Settings.
   Accepted with that rule, and not guarded against: an installed copy's
   Velopack hook registering in the very moment a portable copy takes its
   registration back can lose the installed copy's entries until its next
   start; and the command names a path, so a registered copy on a stick that
   is pulled out leaves types that open nothing until it is turned off or
   another copy registers; a copy moved to another folder re-registers at its new path at
   its next start, and the old path's marker is dropped.
3. **Beside a version 1 portable copy.** Nothing moves one: version 2 keeps
   its own folder (step 1) and never writes version 1's `.data`; reading it is
   what the import does (`import_v1.rs`; the torrents are not moved by it yet). For the import, decided:
   torrents on another drive than version 2's cache go through **copy, verify,
   then delete the original**, as when the viewer picks another drive; never a
   move without the verification, and a failed verification leaves the
   original where it was.
4. **Shipped as a download.** The release attaches
   `FramePlayer2-<version>-win-x64-Portable.zip`, lists it in `SHA256SUMS.txt`
   and describes it in the notes. The site links no version 2 download yet; it
   joins the other two when the landing for version 2 gets its download
   buttons.
5. **What does not travel.** Nothing today: the subtitle service, whose
   password version 1 keeps in the system's credential store, is not ported.
   The note in the settings comes back with it.

Known limit, until the next Skathi release: Skathi 0.12.0 keys the single
instance on Windows by the application's name for an unpackaged app, not by its
data folder, so a portable copy started while an installed one runs hands its
file to the installed one (and the other way round).

**To do when a Skathi release after 0.12.0 is out** (search for this line; it
is the whole job). Upstream fixed it on master on 2026-12-10 (skathi#360,
commit `844e175ee`, after the 0.12.0 release): the key now includes the folder
given to `Builder::data_dir`, which both copies already pass
(`.data_dir(commands::data_dir())` in `windows/app.rs`), so no host code
changes:

1. move the two `skathi` lines of `src-skathi/Cargo.toml` and the two
   `@skathi-native` packages of `app/package.json` to the new version, as
   `src-skathi/README.md` describes for a version change, and read that
   release's notes for anything else it breaks (`Error::InstanceId` is a new
   variant, for a host that matches the error exhaustively);
2. replace this "Known limit" with one sentence saying the copies are separate
   instances, and extend the changeset if the portable copy is still
   unreleased;
3. in the run on a PC, the last item below: the installed and the portable
   copy started together are two players, each with its own history, and a
   second start of the same copy still lands in its running window;
4. once, the update itself: the installed copy's key changes from the name to
   the folder, so a new version started while the old one still runs would not
   find it. Velopack closes the old one first; confirm that an update from the
   previous beta leaves one process.

`Builder::override_instance_id` came with the same commit and is not needed
for this.

Still open, the run on a PC:

- a first start from a fresh folder writes nothing into the profile or the
  registry: hashes of `%APPDATA%`, `%LOCALAPPDATA%` and `HKCU\Software\Classes`
  before and after. Velopack's `Update.exe` logs to
  `%LOCALAPPDATA%\velopack` when it runs (the root launcher starts it, and so
  does an update), which this run measures;
- the switch on, then off: the copy appears in "Open with" and Default apps
  and opens a type with no chosen default, a type with a chosen default
  keeps it until "Open Settings" changes it; off restores the `Classes`
  defaults, but not a choice made in "Open Settings", which the viewer makes
  again there;
- an update of the portable copy keeps `FramePlayer2-data` and, when it was
  registered, the registration;
- the copy moved to another drive opens its history;
- beside an installed version 2: neither loses its state.

### V2-13. One player, and "Open in a new window" as an option (the option: first version on macOS, then Windows, 2026-12-12)

**Today every launch of version 2 is its own process** (`src-skathi/README.md`,
"A second launch…"): on Windows a second launch or "Open with" makes a second
window with its own mpv and torrent session, and two processes share one
torrent cache and one localStorage, where the last write wins (history, track
choices, geometry). On macOS LaunchServices keeps one process, but a file opened
from Finder while the player runs does not reach the page. Version 1 is single
instance (`tauri-plugin-single-instance`), so this is a regression, and #67 shows
how a second window reads to a viewer: as a bug.

The default, on both systems: **one process; a second launch, a file from the
system and a `frameplayer://` link go to the window that is open**, which replaces
what it plays, as version 1 does. That is Skathi's `"singleInstance"` with
`Builder::desktop_launch(true)` and the page reading `appLaunch` (its `launch`
event with `open-file` / `open-url`), which also unblocks the `deepLinks` and
`openFileSignal` stubs in `app/src/host/`.

Links are done (2026-12-11), under version 2's own scheme: `frameplayer2://join/<code>`
(v2-beta-release, "Room invitations"; `frameplayer://` stays version 1's). Declared in the macOS
bundle and registered by an installed copy on Windows (never by a portable one); a link raises the room dialog with its code.
The invitation the player copies is `/j/<code>?v=2`. Left: the relay's page offering version 2's
button (it offers version 1's alone today, so a `frameplayer2://` link has no page that makes one
yet), `magnet:` from a browser, and a run on Windows.

**The first version is in, on macOS (2026-12-12), and it is not the shape below.**
Skathi 0.12 runs one runtime and one document in a process (a second boot of the
runtime panics; `SkWindow` is a part of the one page drawn by a second system
window), and the host has one mpv and one video layer, so windows inside one
process need Skathi to run several documents first. What shipped is a second
process that cannot overwrite anything: **a guest**, with a copy of the settings
in a folder of its own that goes when its window closes (`src-skathi/src/guest.rs`;
README, "Skathi's own APIs"). The switch "Each file in a new window" (Settings,
General; off by default) sends a file from the system to a new window while
something plays; "New window" is in the context menu and "Open in a new window"
on a card of the start screen. The price, said in the settings of such a window:
what is changed or watched there is handed to the first player and kept (a changed
setting shows in a window already open at its next start). Windows followed the same day,
the same code: a guest there is started outside the single instance
(`SK_SINGLE_INSTANCE=0`, no desktop launch), so a start from Explorer still goes
to the first player, and asks for a sibling over a named pipe open to the user
alone instead of a socket. Left: the Dock menu and the taskbar's jump list, a link or a torrent's card in a new
window (it takes files on disk), the measurement of two and three windows, and
the move to windows inside one process when the engine allows it.

**Which default, counted (2026-12-12).** What a player does with a second file
by default: one window that takes it in VLC on both systems (Windows by its
`one-instance-when-started-from-file`, macOS by being one process), MPC-HC and
MPC-BE, mpv.net, SMPlayer, Celluloid and the players Windows comes with; a new
window in QuickTime Player (a document per file), IINA (`alwaysOpenInNewWindow`),
KMPlayer and bare mpv on Windows and Linux. PotPlayer's default is disputed
between sources. Weighed by the audiences that can be found (cumulative
downloads and one vendor's installation sample, not active users), about
85–97 % of viewers on Windows are used to one window, and 20–55 % on macOS,
where the unmeasured share of QuickTime Player is the whole spread; together
75–91 %. Complaints exist both ways, and those about windows multiplying are
the more numerous. So the default stays one window, and the switch is for the
rest, who are mostly on a Mac.

**Settings across open windows (planned, 2026-12-14).** A setting changed in one
window reaches the windows already open only at their next start: the hand-over
writes the first player's storage, not its memory, and a guest never hears of a
change made in the first. For most settings that is a nuisance; for those that
decide what is sent or remembered it is a promise not kept. The case that raised
it: *Look up covers* switched off in a second window, while the first goes on
looking covers up until it is restarted. To do, for all settings in one
mechanism rather than one by one: a change is applied live in every open window,
in both directions, starting with the privacy ones (the cover lookup, the
catalog) and with the host's own copy of each gate (`syncCoverGate`).

The option, off by default: **"Open each file in a new window"**, plus "Open in a
new window" in the context menu, the start screen's history and the macOS Dock
menu. It is what MPC-HC/BE and IINA offer, against the single window most players
default to. Its shape, as first planned:

- **windows inside the one process**, never a second process: one torrent
  session, one settings store, one history, so nothing is overwritten by
  whichever copy closes last;
- one mpv per window, and **the decode budget is the cost**: two 4K HEVC films are
  two hardware decoders and two render surfaces, so measure the GPU and memory
  with two and three windows before it ships;
- per-window state — what plays, position, tracks, fullscreen, mini player,
  geometry — keyed by window, and the remembered geometry is the last window
  closed; hotkeys and media keys go to the focused window, and media keys to the
  one that played last when none is focused;
- sound: every window plays its own; mute the others when one is unmuted is a
  possible follow-up, not part of the first version;
- casting and watching together stay one session for the app and belong to the
  window that started them.

Not the same as #5 (the film fullscreen on one monitor, a control window on the
other): that is one mpv and a second, mpv-less window, and stays its own item.

## Site

### V2-49. A mixed queue and saved playlists (first version, 2026-12-26)

Asked for in issue 79: files, links and torrents in one queue, and queues that
can be saved. Today every open replaces the queue, and a queue is of one kind:
a folder, a selection, a torrent's files, a plugin's season.

**What stands in mpv's playlist.** mpv's playlist stays the truth for the stretch
around the film that plays. A local file and a web link stand in it as
themselves: mpv opens the one, and its yt-dlp hook resolves the other when it is
reached. A torrent's file cannot: its address is on a server of this session,
and the torrent may not be in the session yet. The queue holds it as a
**reference**, `queued://torrent/<hash>/<file>` (`queue-ref.ts`), and **mpv is
never given one**: it holds the films up to the nearest reference on either side
(`heldAround`, `queue-window.ts`), and `playlist.before` and `playlist.after`
hold the rest, as they do of a plugin's season longer than mpv is given.
Compared with the alternatives, in the code as it is:

| | |
|---|---|
| A window around the film, up to the nearest reference | Chosen. The order, the removal, the drag, the end screen and "next" already work over `before` and `after`; at the window's edge mpv has nothing to go on to by itself, so it waits for the player |
| The reference in mpv's playlist, its failed load intercepted | Written first and dropped: with an audio file mpv goes on by itself (`keep-open=yes`, `prefetch-playlist`), and with any failure too, so it ran through several references before the page heard of the first |
| Only the playing film in mpv, the rest in the page | One owner for the order, but every other queue would have to move to it as well: an album's gapless advance and the folder's growth are mpv's |
| mpv's `on_load` hook rewriting the address | mpv's core waits in the hook for as long as a swarm takes to answer, up to 90 s, with the film before it already gone |

**When an entry's turn comes** (`queue-mix.svelte.ts`) the torrent is added to
the session while the film before it stays on screen, then the file is opened
and the queue is put around it again, as undo and a plugin's season do it. A
magnet nobody has opened yet is one entry until then and its videos after it.
Nothing is resolved when it is added: a swarm is not asked about a film that may
never be watched.

**What an entry is** does not depend on where it plays from: a torrent's file is
its hash and index (`waitingPath`), never the loopback address of the moment.
The failures remembered, undo, a room's "next in the queue" and a list's place
all compare by that. **A preparation is a claim on the player and nothing more**:
going to any other entry, one mpv holds included, is a newer claim and calls it
off (`claimQueue`), and when it succeeds it goes into the queue as it stands then,
since a swarm may take a minute and a half and the viewer adds, removes and moves
meanwhile. An entry taken out by then is not opened. The end screen's countdown is
no such claim: it does not go on while something the viewer opened is on its way.

**A dead entry** (a file that is gone, a torrent nobody answers for) is named on
screen and passed over in the direction the viewer was going. Each entry is
tried once in such a run, round the ends of a repeating queue too, so it ends
(`nextTry`). When the viewer picked that entry over a film still playing, the
film stays: a torrent nobody answers for never took it off the screen, and where
mpv had already let go of it (a torrent that is found and does not play, a dead
link, a damaged file) it is opened again where it was, paused if it was, and undo
knows nothing of the attempt (`comeBack`). mpv itself moves on, forward only, from what it cannot open; that is
said too, and where it holds nothing more the player goes on from there
(`queueLoadFailed`). Going back onto a link is therefore opened by the player,
with nothing after it in mpv's list until it is up (`opensBack`, `fillQueue`): a
dead one would otherwise send the viewer forward to where they came from. A link mpv has moved onto shows the loading plate until it
is open: yt-dlp may take ten seconds to say that a page is gone.

**Adding** goes to the end and interrupts nothing: files from the queue's panel
or dropped on it, "Add to queue" on a card, "Add" beside "Open" in the link box.
With nothing playing the first of what was added starts. A queue that was a
folder's is the viewer's own from then on and no longer grows with the folder.

**Saved playlists** are under `frameplayer.playlists`, a map by id so that an
additional window hands home the lists it changed and not the whole store:

```json
{ "<id>": { "v": 1, "name": "Evening", "ts": 0, "items": [
  { "src": "/films/a.mkv", "title": "A" },
  { "src": "https://example.org/b.mp4" },
  { "src": "magnet:?xt=urn:btih:…", "hash": "…", "file": 3, "title": "C" } ] } }
```

`src` is always what survives a restart: a path, a link, a magnet, or the path
of a `.torrent` nobody has opened yet; never a loopback address. An entry of a
later `v` is left in the store and not shown.

**Where a list was left** is not in the list but in `frameplayer.playlistPlaces`,
`{ "<film>\n<list id>": { "at": 2, "ts": 0 } }`, moved as the list plays; the place
inside the film is the history's, as for any film. Apart for two reasons. A list
played in a second window would send the whole list home with its progress, and
undo a rename, a reorder or a deletion made in the first one. And a key that
begins with the film makes the place an entry like a position, so the receiving
player judges it by its own history rules with the code it judges positions with,
in the page and in the host. The place is looked up by its film when the list is
opened, since the list may have been changed. A torrent saved whole becomes its
files when it is opened; the queue is still that list (`placeInList`), and its
place names the file.

Saving over a list keeps its id. The lists open from the queue's panel and
from a button of the start screen that is there once a list is.

**Privacy.** Saving is the viewer's own act and works with the history off and
for private files; the place is not, and is not written for them. Clearing the
history keeps the lists and forgets every place. See
[sources-and-privacy](rules/sources-and-privacy.md).

**Rooms and television.** The queue is this player's own, in a room as today;
moving on by it is what the room allows. A television is not given a torrent
that is not open yet: that entry is refused with a word.

**Left out:** plugins' films (a season is asked for by its plugin and queued
again with each episode, so what was added would be lost: adding to such a queue
is refused, and saving leaves its films out and says how many), subtitles added
to an entry, import and export of `.m3u8` (one opened today still becomes a
queue, which can be saved), preparing the next torrent before the film ends,
folders inside a playlist.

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

- Does a Velopack update of a bundle in `/Applications` work from a standard
  (non-admin) account, where that folder is not writable? (V2-2) To check before the beta release (the owner, 2026-12-07).
- **To check before the beta release: the interface appears slowly on Windows** (the owner, 2026-12-07). Measured on the test PC with
  Skathi 5ae34bc5: the page's first frame comes 380 to 540 ms after the process starts, the host itself being up
  after about 20 ms, and the control bar is drawn at 910 to 1015 ms with a file given at launch. The shader cache
  (#265) is not the cause: a warm cache turns the glass effect's 680 to 785 ms compile into a 0.2 ms read, but
  that compile already ran on a background thread and the bar comes only about 60 ms sooner. What the 400 to
  500 ms before the first frame are spent on has not been looked at.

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
- **Researching the interface's shake while a corner is dragged** (the owner, 2026-12-06; declined). Dragging
  the left or top edge, most visibly the top-left corner, moves the window's origin a frame before the page is drawn
  at the new size, so what should stand still steps and comes back. That is the compositor and the engine, not the
  page: on Windows it was measured and fixed upstream for a growing window (argon-chat/skathi-gpui#2,
  KNOWN-ISSUES 20 and 37), what is left is a shrinking window and macOS, where the fix is Skathi presenting inside
  the window's own size step, and nearly every application shows the same. The bars are already away for the whole
  of a resize (`chrome.unsteady`). Not worth research of our own; it moves with Skathi's live-resize work ("Live
  resize at the display's rate everywhere") and is looked at again when that lands.
