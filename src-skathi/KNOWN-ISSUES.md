# Known issues of version 2

Problems seen in a build of version 2: the symptom, the cause, what in the code holds the fix, and what is still open.
Code cites the entries by number, so a number is never reused or taken out (there is no 18). Measured numbers are of
one machine a system (an M3 Max at 120 Hz; a PC at 3840x2160, 150 %, 240 Hz) unless an entry says otherwise. "Not
checked" means just that. Most runs are driven in process, with no synthetic input, so a real pointer or key is rarely
among what was checked. The full text, with every measurement and dead end, was last in commit `e94526e3`.

Four entries had another number on the branch where they were written: 37, 38, 39 and 40 of a macOS change there are
40, 41, 42 and 45 here. A few places still cite the old ones: the comments on mpv's property reads (38, read 41).

## Open

What still happens, or was never found out:

| Entry | What is left |
|---|---|
| 10–13 | Windows: the hover jitter not reproduced, "+" 1.5 px low, box shadows weaker than a browser's |
| 19 | Windows text: line boxes a third of a pixel off at 150 %, "…" in Chinese |
| 20, 37 | Windows: the page is a frame late in a live resize that shrinks; the black backstop not measured again without it |
| 24 | macOS: a black picture under `FPUI_PIN=0`, a measurement switch |
| 31 | macOS: a 1–2 frame jump at the start of every way into fullscreen |
| 49 | macOS: black squares in the old sun backdrop, not explained |
| 50 | Windows: a laid-out backdrop too large while the page itself resizes the window |
| 61 | the context menu's windows: what Skathi's popups lack |
| 62, 103 | two stalls seen once each and never again; the settings' window now and then opening 32 px too high |
| 63 | macOS: one page frame of old glass as the window comes back; the set-up's demo plays on behind a cover |
| 55, 57, 67, 120, 126 | Skathi's, avoided here and not filed upstream |
| 72, 75, 89 | a live resize of onboarding slower than a film's; Windows not measured since Skathi's fixes |
| 75 | macOS: presenting stopped once after a pinch, 1 run of 18 |
| 83, 112 | a crop taken off shows the picture 4–7 % off for two frames; macOS: holds of a fit while the page changes its file |
| 88 | Windows: a full window's step is close to the slot it has |
| 97 | macOS: a late first step when a resize begins over a playing film |
| 100 | Windows: the glass effect's build holds the page for about 2 s after a start |
| 101 | why a viewer's report hung; the slow scroll of one large text node, Skathi's, not filed |
| 111 | macOS: the old film back for a moment between two files, 1 run of 13 |
| 117 | a plugin's grid still drops some frames |
| 118 | Windows: software decoding under full load |
| 122 | macOS: a pinch that no longer sized the mini player, seen once |
| 123 | a wrong guess of a film's shape takes the whole way there and back |
| 125 | Windows: late frames under a glass menu inside the window |

Fixed but never checked where it counts:

- **Windows:** 40 (whether it happens there at all), 42 (the shader), 70, 77, 79, 81 (the look of the result), 91, 92
  (the drag, run again), 100, 102, 113, 115–117, 120, 121, 124, 126.
- **macOS:** 99, 109.
- **A real television or AirPlay receiver:** 15.
- **HDR output:** 27, 33, 51, 53, 118. **An SDR display on Windows:** 28, 43.
- **A second display, or another scale:** nearly every entry about the window (9, 14, 16, 23, 27, 31, 53, 57, 61–64,
  76–80, 83–86, 106–112).
- **A real pointer, key or button** where the driver may not stand for it: 8, 9, 26, 38, 40, 47, 77, 78, 82, 85–88, 92,
  93, 98, 99, 103, 105, 119, 121, 122, 124.
- **A 60 Hz display:** 37, 63, 106, 110–112, 125.

## 1. The volume cannot be changed (Windows beta.1)

**Explained.** That beta started muted unless told not to, and rewrote every volume the page set to 0. `FPUI_MUTE=1` is
now the only switch that silences.

## 2. Moving the window stops playback (Windows)

**Fixed in Skathi** (argon-chat/skathi#110). `startDragging` ran the system's modal move loop inside Skathi's own frame
draw: no page frame, no JS and no video composite until the release.

## 3. Resizing: the video lags and flickers (Windows)

**Fixed** (`windows/mpv.rs`). The video layer committed DirectComposition itself during Skathi's paint, ahead of the
page's frame, and took its stretch off before a frame of the new size had been presented. Now Skathi's commit after its
present carries a placement, the old stretch stays until a frame of the new size is presented, and a forced turn is not
paced. A sizing loop has its own rule since: 37.

## 4. Dropping a file does nothing

**Fixed** (`app/src/host/file-drop.ts`). Skathi delivers a drop as DOM drag events, which the page must accept. Its
paths are readable only in the drop, not while the drag hovers; a folder goes to mpv as it is.

## 5. The Skathi tarballs do not match `bun.lock` on Windows

**Gone.** The packages come from npm since Skathi 0.12. Should something be packed on two systems again: macOS's tar
archives extended attributes, Windows has no file modes, and zlib writes another OS byte into the gzip header.

## 6. `cargo clippy` warnings

**Gone.** Both systems run clippy with `-D warnings` in `rust-v2.yml`.

## 7. The notices on Windows

**Settled.** Version 2 ships its own `THIRD-PARTY-NOTICES.md`, rendered from `licenses/v2.json`, which lists what the
Windows libmpv links statically and the MSVC runtime DLLs beside it. `notices:check` guards it.

## 8. The wheel moves the volume by 2–3 (Windows)

**Fixed in Skathi** (#121): a notch is a browser's 100 px, where it was 48. Not checked with a real wheel.

## 9. Resizing only from outside the edge (Windows)

**Fixed in Skathi** (#122): `startResizeDragging`, which the page's strips inside the edges (`ResizeEdges.svelte`)
call, did nothing. The top edge is 47. On macOS the inside band, about 3 pt, is AppKit's own, as in any window.

## 10–13. The settings sheet against Edge (Windows)

- **10, text off-center, Russian in another font: fixed.** Skathi does not center a button's label, and it left a
  `unicode-range` face `unloaded` while its text was on screen: `shell/fonts.ts` loads the interface's face after
  mount, and that face is one file now. The hover's jitter was not reproduced.
- **11, the "other" field's double outline: fixed.** Skathi did not paint a `:focus-within` rule; the page uses it
  again (`StepRow.svelte`).
- **12, "+" on the keys tab: open.** Centered across, 1.5 device px low where Edge is 0.5 high.
- **13, weaker shadows: partly.** Skathi keeps the first of two drop-shadows, so `Overrides.svelte` gives the logo one
  darker shadow on Windows (89 % of Edge's). `box-shadow` is lighter at the box and wider than Edge's: Skathi's blur.

## 14. Fullscreen dimming

**Replaced.** The change went through black. The animated transition is the default on both systems (Windows:
DirectComposition moves the video's visual, 27; macOS: 21, 22, 31, 32). `FPUI_FS_ANIM=0` is the old fade.

## 15. Casting finds nothing

**Fixed.** Google Cast, DLNA and AirPlay are in the host (`src/cast/`, `src/dlna/`, `airplay.rs`, `macos/airplay.m`;
the rules are the casting chapter's). Tested against receivers of the tests' own on loopback, and AirPlay over a
scripted backend. What version 2 does its own way, and why:

- **A session's goodbyes are read to the end** (`Pump::hang_up`, 400 ms at most). A socket closed with an answer unread
  is reset by Windows, which discards the STOP the television has not read yet.
- **ffmpeg is in a job object on Windows** (`end_with_the_player`): no child ends with its parent there, and a player
  ended by force left ffmpeg writing a copy the size of the film. Its `.part` stays until the next prepare or the
  prune.
- **A stopped server takes its open connections with it**; quitting ends a live session.

**Windows' firewall** (measured, read only): a new executable gets no Allow rule from the installer, and Windows may
add Block rules for its path. Discovery still works; the receiver accepts the load and then fetches nothing, which the
page reports as the firewall's.

**Not checked:** a real television over either transport; everything an AirPlay receiver decides (the list's place, the
route going external, a refused rendition and the fallback, tracks, sleep); the firewall's question on a copy that
never served one; the local-network prompt of a packaged Mac copy. A computer put to sleep by
hand or by its lid takes the server with it; by itself it stays awake for the session,
unless the film has been paused for 30 minutes. Ending a session during its prepare puts the local film back where the session began.

## 16. The traffic lights (macOS)

**Fixed.** Too far left, and nearly black in an inactive window: the window followed the system's light appearance. The
host sets `darkAqua`, and `shell/start.ts` places the lights through `setTrafficLightPosition` at (19, 19). Version 1
grows its title bar instead; here Skathi places the buttons on every layout, so its setter is the only lever. Not
checked: a change of display or appearance.

## 17. Freezes during a live resize (macOS)

**Fixed.** The bars were kept up and laid out at every step. The host reports a live resize (`resizing`, both systems)
and they step aside, as in version 1. What else slows a resize: 41, 75, 89, 97.

## 19. Windows text against version 1

**Chosen: DirectWrite with `font-dilation: luminance`** (`Overrides.svelte`, `html[data-sk-windows]`). Ink against
Edge's 1.03 with it, 0.97 without (the control panel 0.91), text boxes unchanged. Refused after measuring at 100, 125
and 150 %, with Rubik and again with Onest:

| | Why not |
|---|---|
| Skathi's own rasterizer (its default) | 1.14 of Edge's ink and softer at every scale; `antialiased` makes it pale |
| `subpixel-antialiased` | color fringes, where Edge has none |
| `line-metrics: snapped` | every line box a pixel taller, menu rows 3.6–5.2 px off |
| Onest with ttfautohint's instructions | sharper by the number, but the lowercase is drawn out upwards and the eye of `e` narrows (2.8 to 2.2 px); the owner refused it by eye |

Chinese regular text looks thin beside Onest and has Edge's ink as it is (1.00): YaHei UI has no weight between Regular
and Bold.

**Open:** `line-height: normal` at 150 % is a third of a CSS px off Chromium's whole pixel, so a settings sheet drifts
by up to 7 px over four groups. "…" and quotes in Chinese come from the interface's face, 5 px narrower, because Skathi
does not consult `local()`, which `Han Punctuation` is. Not looked at: displays really at 100 and 125 %, text over a
moving picture, the other faces.

## 20. Live resize: the picture flickers or doubles, the window's edge jumps (Windows)

**Mitigated, then fixed upstream for a growing window.** DWM showed the window's new frame one desktop frame before its
content, with or without a video (88 of 796 frames), and the window is transparent, so the desktop showed through. A
black visual behind everything (`make_backstop`, `windows/mpv.rs`) fills the strip: 0 frames. argon-chat/skathi-gpui#2
draws before the rect is applied when no side shrinks (88 to 2 without the backstop). From the host a synchronous
redraw and a compositor wait in `WM_SIZE` changed nothing.

**Left:** the page is a frame late when the window shrinks. The backstop has not been measured again without itself
since that fix (`FPUI_BACKSTOP=0`); it is also the ground of 27, 33 and 51.

## 21. Two fullscreen transitions (macOS)

**Fixed.** `toggleFullScreen:` with a sender (`fullscreen.m`) is handed to the page's own command, so every way in is
one path and one animation.

## 22. Where the picture ends up (macOS)

**Fixed.** The picture jumped 17 pt down after the way in, and stood between black borders after the way out. The way
in goes to the frame AppKit gives a fullscreen window (below the notch), not to the screen's; the way out is the host's
own, the held picture filling the window (`fullscreen.m`). `FPUI_FS_EXIT=system` keeps AppKit's.

## 23. A black flash around the window when leaving fullscreen (macOS)

**Not ours.** The desktop's wallpaper goes dark for 1–2 frames as the Space switches back, in a browser's native
fullscreen too. A screen capture never sees it; a phone at 120 fps does.

## 24. `FPUI_PIN=0`: a black video area (macOS)

**Not investigated.** A measurement switch of the video layer that no package sets.

## 25. A very dark picture, SDR and HDR (macOS)

**Fixed.** Every file went to mpv's linear output and was shown in 8-bit sRGB drawables: a gamma applied twice, and HDR
never in EDR. SDR files now get 8-bit sRGB surfaces and the page's own `target-trc`. HDR files get PQ in BT.2020 with
no tone mapping of ours, in a 10-bit layer tagged BT.2100 PQ with HDR10 metadata, and macOS maps it. Now SDR equals
version 1 and bare mpv, and HDR QuickTime. Two other HDR ways were measured and are wrong: linear EDR lifts the black
(dark p10 0.148 against 0.018), a half-float drawable tagged PQ crushes the shadows (dark median 0.0029 against
0.0216). Not checked: HLG, a display without EDR, a file with mastering metadata.

## 26. Quitting does not stop playback at once (macOS)

**Fixed** (`macos/quit.m`). gpui answered `applicationShouldTerminate:` with "later" and never replied, so the process
lived until Skathi's 4 s deadline, playing on hidden. The first sign of a quit hides the picture and pauses mpv (+1
ms), and the process is gone at +0.25 s. Since Skathi 0.13 gpui ends the loop itself; the host's reply and its wake-up
events stay for a gpui that waits again. A quit held for the page's last words: 119.

## 27. The picture stretches through fullscreen (Windows)

**Fixed** (`windows/mpv.rs`). While the box changes, the swap chain keeps its size (`SETTLE`, 120 ms), and it was
stretched to the box with two scales. `PicLayout::rect` repeats mpv's own placement (`video/out/aspect.c`), and `fit`
maps the picture's rect in the old chain onto the one mpv will draw, with one scale. Aspect error at most 0.24 % in
every frame. Coming from the mini player the picture is soft until the chain is resized at the end.

## 28. Windows color, checked against the Mac's 25

**Not the Mac's defect.** On an HDR display the video goes out as PQ in a 10-bit HDR10 chain and is as bright as Edge
and Media Player (within 1.1 %); on an SDR one it goes into an 8-bit chain. That chain forced `target-trc=srgb`, which
lifted the shadows (2.93 nits against Media Player's 1.94 at 1/11); it keeps the interface's own now, as version 1.
`FPUI_SDR_TRC` sets it for measuring. SDR on an HDR desktop follows mpv's BT.1886: mid-tones 8–12 % darker than the
system's players, kept as version 1's. Not checked: a real SDR display (measured as the compositor shows it on HDR).

## 29. The picture shorter after fullscreen round trips (macOS)

**Explained and fixed.** No size drifts over 10 round trips: the missing 70 pt was the control bar over the picture in
the capture (`macos/live_resize.rs` cites this). The exits that jumped 117–174 pt started their animation from a
main-queue block, up to 1 s late behind gpui's own work; from the run loop every exit stepped before `Did`, 200 of 200
(`fullscreen.m`). What is left is AppKit waiting for the window server under load.

## 30. The disk image: what updates and what does not (macOS)

**Works as meant.** A copy dragged to `/Applications` or `~/Applications` updates with no password and stays the
user's. The first update after an install is a full download, since the image leaves no base package; the next are
deltas. A copy run from the image, or translocated, refuses the update ("is not writable") instead of asking for an
administrator's password.

An uninstall by the Trash leaves the data folder, Velopack's cache and the preferences file. **Not checked:** the
first-launch dialog, a real Finder drag, a standard user (who cannot write `/Applications`; if the copied bundle is
then not theirs, updates are refused as above).

## 31. Fullscreen: the black bars grow in small jerks (macOS)

**Fixed.** The window was stepped from the main thread and 35–56 % of the steps missed a display frame. The window
takes its end frame at once and Core Animation moves the video layer in the render server: stutter per 100 frames 66–80
to 13–28 on the way in, 41–48 to 8–13 on the way out (1080p SDR and HDR). `FPUI_FS_MOVE=window` keeps the stepped
window. The way out is 32's. **Left:** a 1–2 frame jump at the very start of every enter, before our animation begins;
a 4K SDR enter is now and then about a second long.

## 32. A bounce and a beep from the second fullscreen on (macOS)

**Fixed** (`fullscreen.m`). AppKit takes the first responder from a view it hides and does not give it back, so after
the first transition F and Esc reached the window and not the page: the host hands it straight back, and again when the
page is shown. The page must be hidden, not transparent: transparent, it kept presenting and held the layer's animation
by 250 ms. On the way out the fullscreen mask comes off at once and the window itself shrinks, or the Space's black
stands around the picture until the end.

## 33. Leaving fullscreen: two windows at once, and the bars come back by themselves

**Fixed.** The backstop (20) was never clipped, so on Windows the whole screen stayed black around the shrinking
picture: it is clipped with the picture's box (`windows/mpv.rs`). The interface goes before a change either way
(`windowTransition`, `window-transition.ts`; `chrome.hushed`).

**The rule for its return** is `barsReturn`: by itself in onboarding both ways, on the start screen on the way out, and
where the controls are set never to hide. With a film, playing or paused, the picture stays bare until the viewer does
something. On a Mac whether a transition runs is asked of `fs_busy`, not of the target, which is true for as long as
fullscreen without a Space lasts. Not checked: "never" seen on a screen, touch.

## 34. Quick fullscreen toggles end in the state not asked for (macOS)

**Fixed.** 4 of 24 quick sequences ended wrong, as requests were compared with a window style that is the target's from
the start of a transition. `fullscreen.m` keeps the wanted state (`fpui_fs_want`): asked for at once when idle, applied
at the end of the running transition otherwise. The page reads its own from `fsTarget`. 24 of 24 after.

## 35. Quick fullscreen toggles: the picture in a corner, the wrong final state (Windows)

**Fixed.** 14 of 30 quick sequences ended wrong. A toggle is decided against the state asked for last
(`lib/fullscreen-request.ts`), and the host runs one transition at a time and counts only the last request (`FsQueue`,
`windows/mpv.rs`): 60 of 60 after.

The picture in the corner for a frame was a race: the compositor took the window's move and the picture's new place in
different frames, 8 of 75 entries. The move now waits for the compositor's frame to end (`fs_moving`, `sys.rs`): 0 of
70. Any delay in that handler loses the race again (a log line there did, 11 of 12). `FPUI_FS_FLUSH=0` is the old
behavior. The landing of the way out: 53.

## 36. Live resize: the picture doubles and the edge jumps (Windows, a corner drag)

**Fixed in Skathi 0.9.** With the shape held, its choice of a corner's leading side swung between two fits on every
step. A rule of the host's own that corrected it (gone) then made corners unable to shrink, once Skathi had fixed it:
`WM_SIZING` must reach Skathi untouched (`sys.rs`).

## 37. Live resize: the picture lags and flickers at the far side (Windows)

**Fixed for the video.** The picture's box came with the page's frame, which is late when the window shrinks. In a
sizing loop with the picture over the whole client area the host owns the box: `WM_WINDOWPOSCHANGING` waits for the
compositor's frame (`size_moving`), `WM_WINDOWPOSCHANGED` sets the box and commits (`sized`, `windows/mpv.rs`). In such
a loop a picture that mpv would end within a pixel and a half of the box fills it. In step 0 of 49 before, 49–50 of 50
after. `FPUI_RZ_SYNC=0` is the old behavior, `1` leaves the wait out; `FPUI_RZ_FILL=0` keeps mpv's rounding. **Left:**
the page itself, a frame late when the window shrinks (20).

## 38. A double-click near the top edge: a window wider than the screen (Windows)

(Cited for a wait in mpv's property reads: that is 41.)

**Fixed** (`windows/sys.rs`). The top 12 px of the client area are the sizing border, and a double-click there is the
system's "maximize vertically", which sizes the window with no `WM_SIZING`, so the held shape was never asked. From a
window that tall Skathi's fit then answered a drag with a width past the screen.

- With a shape held (`shape_held`) a double-click on the top or bottom border is a plain press. It does not toggle
  fullscreen either. Without one it stays the system's.
- After Skathi's fit the rect is kept inside the work area, shape held (`held_on_screen`): 0 of 64 answers past it, 48
  before.

`FPUI_SHAPE_GUARD=0` is the old behavior of both. Win+Shift+Up and the snap layouts reach the window the same way and
are left to the system.

## 39. The glass bar's first appearance after a start flashes dark (Windows)

**Fixed.** The bar's first frames are drawn over the last picture handed to Skathi, and before the first show that was
from the start of the file: a film's black opening. While nothing reads the picture a frame is handed over every 250 ms
(`unread_keep`, `windows/backdrop.rs`): 16 of 16 starts before, 0 of 14 after, for 4 copies a second and 10 MB of GPU
memory. `FPUI_GLASS_KEEP=<ms>`; `0` is the old behavior.

## 40. Fullscreen from a small window: the picture at the top, the window stretched afterwards (macOS)

**Fixed.** Skathi fits a window to its limits whenever one changes, unless it is fullscreen by its style, which
fullscreen without a Space never is. The page, reading its sizes a frame apart, changed limits in the middle of the way
and got 1728x724 of 1728x1084. `whenWindowOwn` (`host/window.ts`) holds the page's limits, sizes and positions while
fullscreen owns the size (`fsOwnsSize`) and applies the latest afterwards.

- A film of another shape opened in fullscreen: no glide on the way out; the hold takes the shape at the width the
  window has.
- A window over the screen's edge came back moved inside it, since AppKit fits windows as the menu bar returns;
  `fullscreen.m` puts the frame back in the same turn.

`fsOwnsSize` is false on Windows, where this was not looked for.

## 41. Resizing the window while a file plays goes in jerks (macOS)

**Fixed.** The main thread waited for mpv in property reads, a median 23 ms for the first read of a batch. mpv's own
`stats.lua` observes `current-window-scale`, which mpv works out at every change of size by a call into its VO thread,
and that thread sleeps until the next frame's time. `load-stats-overlay=no` unless the options name it (both hosts'
`mpv.rs`; the overlay cannot be reached here), and `glass-content.ts` does not read `osd-dimensions` again on macOS,
where its events follow every size. 65 to 88–90 window frames a second at 1080p24, intervals over 33 ms 57 to 3–4.
`FPUI_PROP_LOG=1` times each read, `FPUI_MAIN_SAMPLE` says where the main thread is. The rest of a resize: 75, 97.

## 42. The glass bar: pink subtitles, dark spots, imprints along the edge

**Fixed in the shader** (`app/shaders/liquid-plus.slang`):

- pink: the dispersion replaced red and blue by single unblurred taps; all three keep the blur now;
- spots: a bright pixel with nothing as bright around it is darkened (a white control over a lone white disc is 1.1:1
  without that, 4.7–6.0:1 with it), and "nothing" was 16 single taps, which flipped between the pixels of one glyph. It
  is asked of the blurred picture now;
- imprint: brightness was read under the pixel and color where the glass refracts to; both are read there now.

Glyph pixels with a hole 8–10 % to 0. The default bar has another darkening since, by a limit on what is bright (the
effect's last argument), so `FPUI_GLASS_ISOLATE` (`2`, `1` the old test, `0` none) acts only on an effect string whose
limit is 0. Not checked: the effect's own GPU time.

## 43. The onboarding backdrop on Windows: a black window, then a red disc

**Fixed, and the backdrop is another since** (a clip of a star, `onboarding-star.glsl`; the sun is
`FPUI_ONBOARDING_SUN=detail` or `source`). What a shader of ours in mpv must keep to:

- **A pass that draws the picture hooks `MAIN`, not `OUTPUT`.** After `OUTPUT` the image is in the target's encoding,
  and sRGB values on the HDR10 chain are read as PQ: a flat saturated red. A pass on `MAIN` with `WIDTH OUTPUT.w` is
  still drawn per window pixel.
- **A texture saved in one pass lives only in the pass that made it.** With `video-sync=display-resample` the output is
  a second pass over a cached frame and the hook was skipped, 95 of 96 frames. The demo runs with `video-sync=audio`
  (`windows/app.rs`), which also saves 128 MB of GPU memory in fullscreen.
- **A pass that does not compile leaves a black window**: nothing falls back.

The cursor over the demo's bar was one event behind; the page asks the host to say the pointer's place again
(`pointer_refresh`, `sys.rs`). Not checked: a Windows display in SDR.

## 44. Onboarding's sun out of shape while the window changes size (Windows)

**Fixed** (`windows/mpv.rs`). A picture that is laid out in the window (`window_picture_laid_out`) was stretched with
the swap chain while the box changed, up to 29 % through a drag. It is shown at one scale about the window's middle
(`laid_fit`), from a chain made wider than the window so that nothing is uncovered (`laid_chain`). 0 frames out of
round in fullscreen round trips and drags of every edge. A drag past the chain's margin shows black at the sides until
the new chain comes. Films take none of these paths.

## 45. Onboarding: the sun at another scale while an edge is dragged (macOS)

**Fixed** for the laid-out picture only. The layer was given the next size's picture 50–100 ms before the window's new
size reached the screen. The first drawable of a new size now goes with the layer's frame, in its transaction, waited
for 12 ms at most (`fp_resize_begin` in `macos/backdrop.m`, `sized_with_frame` in `child.rs`): 0–3 frames of about 520
off by over 1 %, 38–54 before. A film is presented as it was (75). `FPUI_RESIZE_SYNC=0` is the old behavior.

## 46. Onboarding: black above and below the picture while a side is dragged in (Windows)

**Fixed** (`laid_scale`, `laid_chain`, `windows/mpv.rs`). 44's chain is measured by the window's height; narrower than
4:3 the measure is its width, and the chain was too short. The scale is never less than what covers the box, the chain
is remade at once when the box crosses 4:3 in a sizing loop, and a narrow chain is a quarter taller than its box. 0
frames with strips; for two to four desktop frames at each remake the disc is larger by the last step's share.

## 47. The top edge did not resize the window (Windows)

**Fixed.** The top 12 px of the client area answer `HTTOP`, and the page also got the press; its own sizing request
released the capture and ended the system's loop. `border_press` (`sys.rs`) gives that press to the system alone; the
last 10 px at either side are corners. The other three borders have no such overlap. Not checked with a real pointer.
`FPUI_TOP_PRESS=0` is the old behavior.

## 48. Onboarding's start: the music before the window, and the page in pieces (Windows)

**Fixed.** mpv plays the demo 0.6 s after the launch; the page's first frame comes at 2 s, because the glass bar's
first draw waits 1.4 s for its pipeline.

- The demo's sound waits for its first presented picture and comes in over 0.6 s (`demo.svelte.ts`,
  `picture_presents`).
- `start-cover.ts`: a black box over the page from before its first frame until the page and the picture are both
  there, or 1.5 s. Under it a 4 px element with the glass effect has the pipeline built before the window shows.

`FPUI_GLASS_START_COVER=0` leaves the cover out. A film and the start screen have none. **Left:** the 1.4 s, spent
ahead of the window.

## 49. Black squares in the sun for a moment (seen on macOS, rare)

**Open, and only for the sun:** onboarding's backdrop is a clip now (43). Not reproduced on Windows: 0 frames with a
hole of 16,220, the shader's clock stepped through 300 hours, four window shapes, fullscreen and drags. In the shaders
nothing divides by, or takes the root of, a value an ordinary frame can make zero or negative; a target of no size
would spoil the whole picture, not squares.

If it is seen again: the right part of the disc lies under the panel, whose glass draws a copy of the picture, so see
whether the squares stay inside the panel's box, and capture the layer and the glass apart. Otherwise look at frames
around a resize or a fullscreen change, where the second pass's size and the target's may differ and a tile-based GPU
leaves uncovered tiles, and at the frames after the demo's source restarts.

## 50. Onboarding: fullscreen from a narrow window showed a corner of a huge sun (Windows)

**Fixed** (`windows/mpv.rs`). 46's remake ran in the middle of the way in, under a transform made for the old chain. It
does not run through a fullscreen change now (`fs_moving_picture`), and a change between a box narrower than 4:3 and a
wider one gets a chain serving both (`Span`: the shader's `sun_r`, `sun_x`, `sun_y` are scaled to it, set while no
frame is being drawn). 0 frames off from every window size.

**Open:** a window the page itself resizes (onboarding growing one too small for its panel) shows the laid-out picture
up to 1.5 times too large until the size settles. Not measured: fullscreen straight after a narrowing drag.

## 51. The window blinked as it appeared (Windows)

**Fixed.** Whole desktop frames with nothing of the window in them, 1–5 a start: the system's opening animation, a
fifth of a second, while the page changes the window's size. The window is made without that animation
(`DWMWA_TRANSITIONS_FORCEDISABLED`, `sys.rs`) and gets its animations back 1.5 s after it is shown. 0 frames in 18
starts, and the window is 60–130 ms earlier. `FPUI_START_ANIM=1` keeps the animation.

A start with a file showed the page's dark base for two desktop frames before the video's black: `data-start-file`
makes the base black from the first frame (`start-cover.ts`). Not checked: animations switched off in the system.

## 52. Default form styles since Skathi 0.10

**Handled.** Skathi styles `button`, `input`, `select` and `textarea` (a padding, a border, a fill, a font, a focus
outline), where the page was measured on bare controls. One `:where()` rule at the end of `Overrides.svelte` takes it
off at no specificity; a component's own rule wins. Two builds' controls are compared with the `forms` step of
`FPUI_GLASS_SEQ`.

- `getComputedStyle(button).fontSize` answers the default 13px whatever is drawn: measure text, not that.
- `:lang()` is dropped by Skathi: a rule for a language is written against `html[data-lang]`.
- `font-family: inherit` was dropped and works since `1b22a3a3`.

Not checked on Windows: the end screen, the room and the subtitle search.

## 53. The window blinked at the end of the first way out of fullscreen (Windows)

**Fixed** (`fs_landing`, `windows/mpv.rs`). One desktop frame in which the window was all desktop, in 39 of 40 first
ways out and never in a later one. The compositor has the restored rect once `WM_WINDOWPOSCHANGING` returns; the
picture got its place in `WM_WINDOWPOSCHANGED`, 1.5 ms later as a rule and 6–7 ms the first time. It is placed at the
end of `WM_WINDOWPOSCHANGING` now, the client corner foretold from the way in, and `fs_landed` corrects a wrong guess:
0 of 100. `FPUI_FS_LAND=late` is the old behavior. A log line printed before that commit costs about 2 ms and brings
the frame back. Not checked: a way out to a maximized or snapped window.

## 54. The end screen's cards at half width: two traps of Skathi

- **A px grid track was divided by the display's scale** (`220px` drawn as 110 at 2x). Fixed in Skathi (#210). The
  page's grids were rewritten without px tracks (`end-layout.ts`, the picture sliders' rows, the catalog's posters) and
  stay so.
- **A percentage width in a keyframe is not interpolated:** it is the end value from the first frame. Animate
  `transform: scaleX()`, or px.
- An inline element beside text in a clamped or nowrap line is a box of its own: the text after it starts a new line. A
  clamped name is one text.

## 55. No shade under the title bar and the minimal bar: a gradient on a pseudo-element

**Avoided.** Skathi paints a color on `::before` and `::after` and no gradient (both systems, still so at `1b22a3a3`,
not filed): over a white picture the title and the minimal bar were white on white. The shades are elements,
`.topscrim` and `.oscscrim`. Also: `font: inherit` followed by `font-size` in one rule draws at the inherited size;
write `font-family: inherit`.

## 56. The home's buttons short of the edge after a change of language

**Avoided.** When a button's words changed, the buttons' box took its new width and the grown name beside it kept its
old one, whatever its flex basis; not reproduced later in a test build on two pins, so what triggers it is not known.
Nothing in such a row grows: `justify-content: space-between` (`NameBlock.svelte`; `TorrentCard.svelte` sizes its
caption).

## 57. Onboarding's window grew in view; a remembered place did not come back (Windows)

**Fixed** (`hold_hidden_rect`, `sys.rs`). At the first show Skathi puts a window back to the rect it was made with, so
a size or a place set while it was hidden was lost. Until the window has been visible, a change back to exactly that
rect keeps the one the page gave. `restoreGeometry` takes the invisible border off the remembered outer size, or the
window grew by 22x11 physical px a start, and `openTall` rounds up. Not filed upstream. Not checked: a second monitor,
a real change of scale.

## 58. The move to Skathi `1b22a3a3`

**Done, nothing regressed** in 574 controls, captures, host calls, start and frame times, CPU and memory, on both
systems. The one change on screen: with `font-family: inherit` working (52), a glyph Onest lacks comes from another
face, so a key's badge and a segment of symbols moved by a pixel on macOS. The Windows font list for controls was not
needed any more and is gone. Never checked: a real first click on an inactive window, touch, a display at 1x on a Mac,
a processor without AVX2.

## 59. The window fitted to a film ended a few pixels short, now and then (macOS)

**Fixed.** Skathi's animated `setBounds` says nothing at its end, 250–275 ms after a 240 ms ask. The minimum and the
shape's hold followed a timer of 240 ms, and Skathi fits a window to a new ratio at the size it has at that moment: 12
of 40 starts ended short. `windowFrameGlide` answers when the window has the size asked for (`glideLanded`,
`glide-end.ts`: read every 8 ms, 80 ms at rest elsewhere, 500 ms at most): 0 of 42. The hold of the film before is let
go before the window moves, on both systems, or it grew to the old shape on the way. `FPUI_GLASS_GLIDE_END=timer` is
the old answer.

## 60. A home card's caption kept its old width

**Avoided.** The card took its new width and the boxes of its caption did not, up to 120 px off, until the text was
laid out again; `width: 100%` did not help. A card says its width in px to its caption, `--w` (`RecentCard.svelte`,
`TorrentCard.svelte`), and a card of the whole list gets its column's width (`gridCard`), not a share of the grid.

## 61. The context menu in windows of its own: what Skathi's popups lack

**On by default on both systems** (`popup-menu.svelte.ts`). To the second frame after an opening: 23 ms on Windows
where the window is reused, 41 made anew, 27–33 on macOS; 8–17 inside the window. mpv drops nothing.

| Missing in Skathi | What is done instead |
|---|---|
| a popup's backdrop cannot be changed while it is open | while a picture slider is dragged the levels go see-through, and the host takes the system's material off every popup and gives it back (`popupMaterial`; `quit.m`, `sys.rs`) |
| a level cannot be opened at a point | `popup-menu.ts` (host) hands over an object shaped like the event |
| inherited text style does not reach a popup's window | the font is named on each level's root |
| the arrows know only `role="menuitem"` rows | every row has the role; a side arrow on a slider's row changes it by 1, by 10 with Shift |
| Space and Enter are the menu's while it is open | nothing: Space does not pause |
| the corner, the rim and the shadow are the system's | accepted; the plate has none of its own |
| a level has no scroll of its own | nothing; a menu taller than the screen was not tried |

**Not checked:** a real pointer (the hover that opens a submenu, a drag across a level's edge, the wheel) and real
keys, native fullscreen and Spaces, a second display, a screen reader, another program taking the foreground (Windows).
`appWindow.minimize()` did nothing while a level was up.

## 62. A window of the page's own beside the player's: what Skathi leaves to the app

- **The mini player is another system window** (macOS: gpui makes a panel and hides the first window). The settings'
  window left the screen with its parent; it has none now (103).
- **`quit.m` stops mpv when a `GPUIWindow` closes**, and any `SkWindow` is one: only the first one made counts.
- **A window opens with its frame's corner at `bounds` and is moved with its content there** (macOS): `openingBounds`
  (`host/settings-window.ts`) takes the title bar's 32 px off, and `SettingsHost` corrects what is off by over 2 px
  once. A reading within 2 px of what was asked counts as what was asked, or the window walks a pixel a toggle.
- **No call brings a window to the front:** `fpui_own_window` (`fullscreen.m`). Hiding and showing it left its picture
  up to 2 s behind.
- **On Windows the reported rect includes the invisible border** (7.3 px at 150 %): `contentOf` takes it off.
- `SkWindow` has no event for a move, `window.innerWidth` and `matchMedia()` answer for the player inside it, and
  inherited text style does not reach its root.

**Open:** while this was written, two runs stopped running the page's timers with no error, one at the very start (the
first run of a newly linked executable, ended after 9 s), one 300 ms after leaving the mini player with the settings'
window key. Not reproduced in 180 starts and 384 toggles with a watchdog outside the process. What those showed: a new
executable's first start takes 2.7–2.9 s to the page instead of 1.0, timers of a hidden window are not throttled, and
about one run in ten holds the page for 0.8 s once, not looked into. Not checked: another scale, an input method.

## 63. The glass shows an old picture for a moment after the window was out of sight (macOS)

**Fixed but for one frame.** A window that cannot be seen submits no page frame, so the last picture handed over to the
glass was the one from the moment of leaving. When the window is visible again the host asks mpv for one redraw and
hands it over (`fp_backdrop_window_seen`, `backdrop.rs`; the observer in `backdrop.m`): current from the page's first
or second frame, 10–23 ms after the notice, 28–61 before. `FPUI_GLASS_RETURN=0` is the old behavior. A run with
`SK_WINDOW_FOCUS=never` cannot show this: the page draws on when covered there. Windows measured current (entry 39: a
frame is handed over every 250 ms).

**Left:** the one frame is the page's last, kept by the layer; only Skathi could draw another as the window goes.
Onboarding's demo plays on while its window is only covered (`unseen`, `onboarding.svelte.ts`: 141 presents in 4.7 s
for nobody). Not checked: another Space, Mission Control, native fullscreen; another virtual desktop on Windows.

## 64. The window grew at every way out of the mini player; title bar buttons over white (Windows)

**Fixed.** The frame's size was put back as the content's, larger by the invisible border (22x12 physical px a trip).
The way back takes the window to the frame it left, `windowFrameGlide` at 0 ms.

Skathi does not draw the buttons' `drop-shadow`. A dark outline of their own read as a dirty edge, so the glyphs are
plain white on the title bar's shade: 5.7:1 over a white picture. Not checked: 125, 175 and 200 %.

## 65. A slider dragged with the button held sprang back at the release (macOS)

**Fixed in Skathi** (#244). AppKit gives the mouse-up after a drag a click count of 0, which Skathi took for a canceled
press: a range input went back to its value at the press, and the seekbar's last seek was never sent. Every new Skathi
version is checked with `hptr:dragup` of `FPUI_GLASS_SEQ`, a release as AppKit sends it.

## 66. The seekbar's knob moved by jerks while dragged

**Fixed.** `mpv_command` runs on the page's thread and mpv's core takes it between two steps of its work, so a seek
sent while the last one decoded held the page, and as it returned the next was sent: 91–96 commands in a 1.5 s drag
held the page for over 500 ms in all, and mpv finished 1 of the 18 seeks it began. A preview is in flight until its
`playback-restart` or 250 ms (`seek.svelte.ts`). The 1 s resync, 22–77 ms at once, waits while a seek gesture runs
(`boot.ts`). Frames at p95 31–36 to 12–15 ms. Measure with `kdrag` of `FPUI_GLASS_SEQ`. **Not done:** an asynchronous
seek in the host (`mpv_command_async`), which would take the wait away for good.

## 67. Rows drawn as if hovered: an image from a custom property in `:hover`

**Avoided, not filed.** With `background-image: var(--x)` in a `:hover` rule Skathi paints the image at rest, on every
row; the rule's other declarations wait for the pointer. A hover is written as the color it makes: `--hover`,
`--press`, `--fill-hover`, `--card-hover` (`app.css`).

## 68. The menus' ends: no fade, then the list cut at half its height

**Avoided.** A mask of two layers, or with a stop in `calc()`, drew nothing, and a stop in px was read in device
pixels. One layer, its stops in percent, written at every measure, and the height watched for the panel's first 30
frames (`MenuBody.svelte`); `Rail.svelte` and `ScrollFade.svelte` write percent too. Skathi reads px stops as CSS px
since 0.15.

## 69. The home's rail swung back, or stopped, under a quick swipe

**Fixed** (`RailWheel`, `lib/wheel.ts`; `Rail.svelte`). A canceled `wheel` makes Skathi put every box under the pointer
back where the event found it, after the page's handler; and a swipe not quite level moved the rail backwards. The rail
cancels every event, decides the direction once a gesture (a clear event, or 40 px of travel), and writes the scroll a
frame later. The arrow that comes up under the pointer is handled with the rail.

## 70. The digits' face changed nothing

**Fixed.** The page is mounted under the root, not under `body`, so nothing inherits from `body`: the font stacks are
on the root and on the windows of the page's own. A face is not laid out again once its file arrives: the variables are
written when the chosen files have loaded, 1.5 s at most (`face.svelte.ts`). Guards: `face.test.ts`, the `facecheck`
and `faceplate` steps of `FPUI_GLASS_SEQ`.

**Not checked on Windows** since: the digits of Inter, Golos Text or Rubik stood 2 device px lower there at 150 %.
Their files carry Onest's vertical metrics now (`scripts/make-faces.py`), which may have been it.

## 71. The home layout's preview: thin borders vanish (Windows)

**Fixed.** It was the whole home under `transform: scale(0.27)`, a border of a quarter pixel. It is laid out at the
size it is shown at, every length in whole device pixels, at least one.

## 72. A live resize on Windows: where a step goes

**Improved twice.** The glass bar's rule was written again at every resize event, and any stylesheet written makes
Skathi compile all of them: held until the size has been quiet for `QUIET_MS`, 100 ms on both systems
(`glass-content.ts`), a film's step went from 30.7 to 14.6 ms and the steps seen on screen from 34 to 63 a second. A
dialog does not measure itself during a resize either (`Dialog.svelte`). Skathi then stopped restyling the whole page
for a size alone and keeps its swap chain (#244): 88's numbers.

**Tried and not kept:** painting the page at most every 16 or 33 ms in a drag (36–37 uneven steps a second); no
compositor wait after an engine frame (the desktop shows through in 1–4 frames a run); not handing the glass its
picture in the loop (no difference).

**Left:** onboarding, 41 ms a step after those fixes. Once, after a drag of the mini player's top-left corner, its
resize and then the window's stayed jerky until a restart: not reproduced in process (the same corner before, in and
after the mini player, eight ways in and out: 16–21 ms a step, memory and handles steady).

## 73. The seekbar's knob moves in jerks during playback

**Fixed.** mpv reports the position once a video frame, so the knob stood for 10 display frames and jumped 2–3 device
px. It glides on the clock a device pixel at a time, only while the bar is shown and the film plays.

## 74. No desktop shortcut after installing (Windows)

**Fixed.** The package asks for both, `Desktop,StartMenuRoot`, as version 1 does.

## 75. A live resize goes by jerks (macOS)

**Fixed for a film**, 45 to 90 steps a second and more. A window step waits for the page's frame, so all the page does
per step comes off the rate.

- **No box is read from script during a live resize**; it took 41 % of the main thread. `deferWhileResizing`
  (`chrome.svelte.ts`) runs a measurement once at the release; an observer takes its entry's size (`observedSize`,
  `borderHeight`).
- **No viewport units** (`viewport-units.test.ts`): Skathi compiles each such rule again at every step. `--win-w` and
  `--win-h` (`window-size.ts`) are written once at the release.
- **The system sizes the video's view** in the window's own step (`live_follow`, `child.rs`; `FPUI_LIVE_FOLLOW=0`),
  except in the mini player and onboarding. How often the drawable follows: 97.

**Left:** Skathi restyles the whole page at a change of size when a sheet depends on it (89). One run of 18 with
`live_follow` stopped presenting, page and video, 240 ms after the release, until it was ended; not seen in 17 more.

## 76. The way back from the mini player: the window at the wrong size

**Fixed** (`window-prefs.svelte.ts`, `mini-geometry.ts`). Skathi fits a window to a limit when the limit changes, at
the size it has then, so the minimum told before the frame grew the mini player on its way. The frame is set first,
waited for, and the minimum told after. From fullscreen the frame to go back to is read once the way out is over. The
frame is kept in CSS px, and on Windows the mini player's own size as the content's, or it grew 14x8 px a trip. Not
checked: a second display.

## 77. A right click flashes the pointing hand as the menu opens (macOS)

**Fixed.** In the frame that creates a level Skathi lays it out in the player's window and takes the cursor of the row
under the pointer. Everything in a level says `cursor: default` (`PopupContextMenu.svelte`); a menu's own window never
resolves a cursor. Not checked with a real right click.

## 78. The way out of the mini player: the picture in its corner (Windows)

**Fixed** (`size_jump`, `jump_to`, `windows/mpv.rs`). The window's size changes in one step and the picture's box
followed only with the page's next frame, 13–92 ms later. In a one-step change outside a sizing loop (the mini player,
a maximize or restore, a fit) the host makes the box the new client area and commits it with the window's rect; a
placement of another size is put aside for three page frames or 400 ms. 59 of 60 ways out before, 0 of 60 after.
`FPUI_SIZE_JUMP=0` is the old path. macOS never had it: the window is another one there and comes at its size.

## 79. The mini player: controls up on entering, a small window elsewhere on leaving

**Fixed** (`toggleMini`, `window-prefs.svelte.ts`; `miniUi`, `chrome.svelte.ts`). On macOS an always-on-top window is a
panel of Skathi's that takes the frame the other window has at the moment of the swap. One order for both ways: the
shape's hold let go, the frame in one call with the mode's layout in the same turn, the swap once the page has the new
size, then the minimum and the hold. From the context menu the swap goes first (`popupClosedAgo`), because the window a
menu has just closed over showed its last page frame for hundreds of ms. The controls go as the way in begins and come
with the viewer's next move or key, not with the reports the window's change makes. Not checked: another Space.

## 80. The old layout for a moment on the mini player's ways (Windows)

**Fixed.** Skathi's swap chain keeps the page's last frame, laid out for the old size, until it presents one at the new
size. For a one-step change of a third of the area or more a topmost composition target shows the picture on black over
the page until then (`Cover`, `windows/mpv.rs`): 42 of 60 ways out before, 1 of 60 after (one desktop frame of a closed
menu). `FPUI_JUMP_COVER=0` leaves it out. The way in sets the frame once, by its outer size, where the edge snap rests
a window.

## 81. The context menu's end rows rounder than its corner (Windows)

**Fixed.** The corner of a level's window is DWM's, 8 CSS px, and nothing larger is on offer: a region of our own has
no antialiasing and no shadow. The rows stand 5 px in, so every row of a level takes 3 px on all corners
(`.popmenu.win`, `app.css`). Not checked: captures of the result.

## 82. A submenu stays at the old row while the pointer rests on the next one

**Replaced by 87.** Skathi's aim is a wedge from the trigger row to the submenu with no time in it: a pointer that
stopped inside it held the old submenu for good. A rest of 200 ms was the first answer.

## 83. The mini player's ways by stages, the fit to a film's shape by jerks

**Fixed by the host's own way** (`windowMorph`, `host/window.ts`; `morph.m`, `morph.rs`). The way in and out (220 ms),
the mini player's change of shape (180) and the fit to a film's shape (240) are one animated change of the frame by the
host, with mpv's last picture held and scaled with the window. The page is hidden and laid out once, at the end: sized
at every step it held the steps 10–65 ms apart, 8–9 now. The target is kept inside the work area of the window's
screen, and a new shape in the mini player keeps its area and its corner (`reformMini`). Windows is 84. **Left:** a
crop taken off in a full window shows the picture 4–7 % off its shape for two frames. Not checked: another Space.

## 84. The same ways on Windows

**Fixed** (`windows/morph.rs`; `morph_begin`, `morph_end`, `windows/mpv.rs`). As 83, one `SetWindowPos` a compositor
frame, 140–212 steps a second on screen. The picture's box is committed with each step (78), 80's cover is up over the
page to its first frame at the end size, and Skathi does not hear of the sizes on the way (`WITHHELD`). The way out
makes the video's chain at the end size before its first step (9–32 ms), since made on the way it stopped the steps for
29–50. `FPUI_MORPH=0` is the old path; `FPUI_MORPH_SYNC=handler` waits in the window's own handler (98–145 steps). Not
checked: the taskbar shown over the corner.

## 85. Leaving the mini player: the menu's place, the screen's edge, the resize cursor (macOS)

**Fixed.**

- In the turn of a click on a menu's row `appWindow.getBounds()` answers for the menu's window, and that frame was kept
  as the one to go back to: `ownBounds` (`host/window.ts`) reads the player's from the host (`windowFrame`).
- AppKit fitted Skathi's panel into the screen as it was ordered in: `fp_constrain`.
- The page's restyle stopped the first steps: the first step waits for three display frames on time, 150 ms at most,
  and a late step moves the curve one frame on (`FPUI_MORPH_SETTLE=0`, `FPUI_MORPH_STRETCH=0`).
- AppKit shows no resize cursor over a panel of an inactive application: `edges.m` sets it.

Not checked: the cursor seen on screen.

## 86. Keys lost after the mini player (macOS); the chapter in its preview cut short

**Fixed.** A click on the mini player's panel gives it the keyboard without making the application active, and Skathi's
swap back asks for the keyboard as an active one. The host makes the player's window key once the swap has landed, and
activates the application if it was active or the viewer's press in our window began the way (`fpui_player_keys`,
`fullscreen.m`). `FPUI_PLAYER_KEYS=0` leaves it out; a run with `SK_WINDOW_FOCUS=never` has it only with `=1`.

The preview's box stood at the pointer, so it could be no wider than what was left of the bar: in the mini player it is
the bar's whole width, moved (`SeekBar.svelte`).

## 87. The submenu: slow at a row's edge, lit after the pointer left, lag in a sweep

**Fixed, the aim upstream** (skathi#252). A pointer heading for the submenu holds it; anything else gives the row under
it its submenu at once: 0.2–0.9 ms where the wedge (82) and a rest took 217–258. Skathi's `motion` policy, asked for in
`host/popup-menu.ts`; `FPUI_GLASS_MENU_AIM=engine` is its default, the wedge. The row of the open submenu has a lighter
fill while the pointer is elsewhere (`data-hot`, `PopupContextMenu.svelte`). Skathi also keeps a closed menu's window
for the next one on macOS (#247), which ended the stalls under a sweep, and places a submenu against its level's edge
(#249). A flick off a trigger the pointer rested on: fixed later (skathi#255). Not checked with a real pointer.

## 88. A live resize goes unevenly on a fast display (Windows)

**Fixed** (`pace.rs`). A step costs 10–15 ms and went out at the first refresh after its work: at 240 Hz 3, 4 or 5
refreshes after the last. A step now goes out at the end of a slot of whole refreshes, the fewest that hold the 90th of
the last 24 costs; a slot grown in a loop does not shrink before the loop ends (it swung between 3 and 4 when the 75th
sized it). At 60 Hz it is one refresh, as before. Uneven intervals 21 of 61 to 1 of 57.

`FPUI_RZ_PACE=0` is the single wait; `coalesce=0` of `FPUI_RZ_DRIVE` applies every place in turn, which the system's
loop does not do. **Left:** a full window's step, 11–14 ms, is close to a slot of four at 240 Hz, so part of a drag
goes at 48 steps a second or has a step a refresh late. More needs a cheaper page step (72).

## 89. Onboarding's live resize far slower than a film's (macOS)

**Improved to 50–60.** Two causes were the page's:

- Its hidden copies of the other steps, which measure the panel's height (`.onb-ghosts`), are over half of its
  elements: they are not mounted during a drag.
- A container query made Skathi restyle every screen at each step. It keeps its shortcut with one since `9d8757e3`; the
  one place that has one is `AudioScreen.svelte`, and `viewport-units.test.ts` holds a new one out until it is
  measured.

An in-process sweep counts as a drag for the page only with `:drag` (`FPUI_FS_TEST`, `sweep:…:drag`). **Left:** the
tree is six times a film's. Windows had 22 steps a second before the first of these and was not measured again.

## 90. Captures of a covered window show the picture black (macOS)

**The capture's, not the player's.** Core Animation does not bring a covered window's video layer up to a new size. For
a harness: run with `FPUI_GLASS_LOG=1` and throw away a capture taken while the log says `seen 0`.

## 91. The mini player's time readout blinked near an end of the seekbar

**Fixed** (`readoutAside`, `seek-segments.ts`). The readout steps aside where the preview's text comes within 4 px, and
that text's width changes with its digits (81–89 px). One that is aside comes back only when the preview is clear by
`ASIDE_HOLD_PX`, 6 px, more. Not checked on Windows.

## 92. A live resize showed the page magnified (Windows)

**Fixed in Skathi** (`44b05b55`). Its D3D12 renderer keeps a larger swap chain through a resize and shows a part of it;
a composition swap chain, which a transparent window has, stretches that part over the whole buffer (1.4 times). The
inverse scale is set with it now. **Open:** onboarding's drag has not been run again on Windows with the released fix
(41 of 548 frames off their place against 166 in a local build, the ordinary step behind the edge).

## 93. A submenu drawn stretched, blinking or empty (macOS)

**Fixed in Skathi** (#247, #260). A reused panel was shown once at its old size; and the frame a panel waits for before
it is revealed now and then does not reach the screen, which left the panel empty: 9 of 900 rests, 0 of 600 since it is
drawn once more after the reveal. Not checked with a real pointer.

## 94. A frame step just after a seek did nothing

**Fixed** (`frame-step.svelte.ts`). mpv's `frame-step` lets go of the pause for one frame, and a running seek swallows
it: a step waits for the seek's `playback-restart` first (`seekLanded`). On Windows a step after steps back was
swallowed by the seek that gives the hardware decoder back: a `playback-restart` with the position unchanged sends the
step once more (`stepForward`).

## 95. Onboarding's start: the control bar up, gone and back before the backdrop (macOS)

**Fixed.** Nothing held the bars until the demo's load took them away. `holdBarsForStart` (`curtain.svelte.ts`) holds
them from before the window shows to the demo's first picture, or `CAP_MS`. Windows has 48's cover.

## 96. A slider's thumb took the arrow; the transport at the left poked past the seekbar

**Fixed.** Skathi takes the cursor and the hover from the input's own box, and the thumb overhung a box the size of the
line. The input is the hit band and the line is `::-webkit-slider-runnable-track`; a page-side `elementFromPoint` shows
nothing wrong, since it counts the thumb. The one-file transport is placed for the pause bars, and the play triangle
8/3 px left of that (`Overrides.svelte`).

## 97. A late first step when a live resize begins over a playing film (macOS)

**Partly fixed.** A drawable of a new size is new memory that the window server registers, and 75's `live_follow` asked
for one at every step: 14 of 24 resizes had a step over 25 ms, 0 of 24 with `FPUI_LIVE_FOLLOW=0`. The bars' fade was
the first guess and weighs little. The view still follows the window at every step; its drawable only once it is over 1
% off, and exactly 100 ms after the last step and at the release (`slack`, `live_frame_changed`, `child.rs`). Pinches
playing 2 of 32 late against 9, an edge in a quiet session the same 5–6 of 32. The picture is at most 1.25 % off the
window's size while it moves.

`FPUI_FOLLOW_QUANT=<percent>`, `0` for every step; `FPUI_FOLLOW_LOG=1` prints steps against drawables. The machine's
load changes the counts within a session, so only runs in turn compare.

**Tried and not kept:** the size asked for after the step's commit (16 of 32 against 18 at 24 fps); the size taken with
the next film frame (14 against 18, and the drawable trails); 0.5 % (5 of 48 against 3); the bars taken off the page
sooner (12 of 40 against 7). **Left:** mostly the page's own drawables, Skathi's: a pool of three, resized at every
step and presented with it. Paused, a pinch keeps 4–5 late resizes of 32 with no film drawn.

## 98. The volume jumped under a fast drag, and its tooltip went

**Fixed.** mpv's reports trail a fast drag by up to 9 units and come in batches, and the volume's popup drew them. The
value is written at once and a report believed only after mpv has reported the value sent last, or after 1 s
(`setpoint.ts`): off the pointer on 1150 of 4665 frames before, 0 after. A press on a slider holds its tip until the
release (`data-tip-drag`, `tooltip.svelte.ts`). The row's own slider was 99.

## 99. The row's volume slider moved by leaps under a fast mouse

**Fixed** (`barInput`, `Controls.svelte`). Each `input` wrote three attributes of the bar, which the engine restyles it
for, and at up to a thousand moves a second no time was left for a frame. The thumb still moves on every one; the bar
takes the value once a frame: gaps between frames at p95 202 to 9.8 ms. **Ruled out:** the 1 s resync (33 reads take
0.1 ms), a report written back over the engine's value, a rounding (every one of 0..100 comes back to itself,
`volume-roundtrip.test.ts`). Not checked: a real mouse, macOS.

## 100. A film opened at launch: the controls late, then gone at once (Windows)

**Fixed but for the wait.**

- The countdown that hides the bars starts at their first drawn frame, not at the poke that raised them
  (`hide-countdown.ts`).
- The glass is drawn once ahead of the bars, by a 4 px element (`chrome.warming`; `FPUI_GLASS_WARMUP=0`), so their fade
  is not spent on the build of its pipeline.
- The shader's sampling loops are `[loop]`: FXC takes 659 ms where unrolled ones took 1586 (`liquid-plus.slang`).
- A file that opens raises the bars only by the viewer's setting (`windowPrefs.barOnOpen`, off): a window's focus
  arriving with the file raises nothing until 1 s after it (`OpenQuiet`).

**Left:** on Windows the page's thread is still held until that build ends, about 2 s after the start before the loops
changed, now with the picture playing and the bars away. Gone only if the build ends sooner or Skathi says when it is
over. **Not checked:** any of this on Windows; the loops' cost a pixel on D3D12.

## 101. The report's window: a slow scroll, and a send that did not end

**Fixed.** Scrolling a box costs Skathi as much a frame as the whole text node it moves, 13 ms for a quarter of a
megabyte: the log is drawn in blocks of 40 lines (`textBlocks`), 21 to 8 ms. The style engine's own debug lines are
kept out of a verbose log (`NOT_VERBOSE`, `logs.rs`). A wheel gesture stays with the box it began on, by Skathi since
0.14.2; the page stops a swipe at the log's end. A send connects within 10 s and ends within 45 (`feedback.rs`), the
page gives up at 60, and every outcome is a line in the log.

**Left:** why the viewer's send hung is not known (no log of it); the cost of a large text node is not filed.

## 102. The mini player's controls answered the pointer in the settings' window

**Fixed** (`inOwnWindow`, `lib/dom.ts`). All windows of the page are one document, so a move in the settings bubbled to
the player's handler with the other window's coordinates. A report from inside a window of its own raises nothing. Not
checked: Windows; the context menu's window (from source only).

## 103. The settings' window lagged behind the pointer when dragged, and moved with the player (macOS)

**Fixed.** It was the player's child, and AppKit drags a child through the application's main thread: 14–16 positions a
second and 9–19 px behind, where a window of its own has about 70 and 0–3. It is an ordinary window on both systems
now. What the child had is done around it (`host/settings-window.ts`, `SettingsHost.svelte`): put in front after the
mini player's swap (`windowRaise`, `fpui_own_window(2)`), hidden while the player is minimized, replaced by the sheet
in fullscreen (`FULLSCREEN_TAKES_SETTINGS`) with its place and a report's words carried over.

**Open:** a run's second opening can come up 32 px higher than asked, 62's correction not applied; not looked into. Not
checked: the drag itself after the change, minimizing, the keyboard's way back to the player as it closes.

## 104. The control bar hid at once, with no fade, after a press on it

**Fixed in Skathi 0.14.2** (#322). A press focuses the bar, and the engine laid the end values of the rules after a
`:focus` rule over the running transition. The script's computed style showed a fade that was not on the screen.

## 105. The cursor stayed over the picture after the bars hid on their own (macOS)

**Fixed.** gpui draws `cursor: none` as the arrow on a Mac. When the page hides the cursor (`chrome.cursorHidden`) the
host asks AppKit to hide it until the mouse moves (`windowCursorRest`, `fpui_cursor_rest` in `fullscreen.m`), only with
the application active, the window key and the pointer over it. `FPUI_FS_LOG` prints why it was left shown. Not
checked: native fullscreen, the mini player, a pointer over a menu's or the settings' window.

## 106. Fullscreen from the start screen: the old window in the corner (Windows)

**Fixed** (`ground_show`, `windows/mpv.rs`). As 80, with no picture to show: the page tells the host the start screen's
color (`windowPictureCovered`), and that color covers the window from the change's own commit until a page frame at
least 33 ms (`GROUND_AFTER`) after the page's first placement at the new size, or 400 ms (`JUMP_HOLD`). Taken away at
that placement, the old frame showed for 2 more desktop frames in one way of three: the first frame after a change of
the swap chain reaches the screen two compositions later. A page with nothing to change may present no more frames, so
a timer ends it too (`ground_expire`). `FPUI_GROUND_COVER=0` leaves it out. Not checked: a 60 Hz display.

## 107. The glass bar's ends black after a change of shape (macOS)

**Fixed** (`show_when_drawn`, `child.rs`). After a way the page's first frame drew its glass over the last picture
handed over on the way, which had the old window's black bars. The page stays hidden until one of its frames has taken
a picture of the new size, both sides within 2 px, or 150 ms: it comes back 28–45 ms later, the picture on screen
throughout. `FPUI_SHOW_WAIT=0` is the old behavior. Windows: 108. Not checked: a pinch with the bar up.

## 108. The glass bar wrong for 150 ms after a change of shape (Windows)

**Fixed** (`windows/mpv.rs`, `backdrop.rs`). The picture for the glass is handed over from mpv's chain, which kept the
old window's shape for the settle time after a way: 15 of 15 fits with a wrong bar for 129–171 ms. The chain is made at
the box's size at once (`chain_now`), and the cover (80) stays until a page frame has drawn its glass over a picture of
the new shape, or 150 ms (`fit_picture_hold`, `fit_picture_done`, `first_picture_like`): 0 of 15. `FPUI_FIT_PICTURE=0`
is the old behavior;

## 109. A pixel or two trimmed off the window right after a fit (Windows)

**Fixed.** The shape's hold keeps the width and takes the height from it, and the fit had rounded each side on its own:
the height follows from the rounded width now (`fitWindow`, `window-fit.ts`; macOS too, not measured there). And the
border was worked out from `innerSize`, a pixel off at 150 %: the host answers it (`window_border`, `windows/app.rs`).
`FPUI_GLASS_FIT_EXACT=0` puts both back. Not checked at 100 and 125 %.

## 110. The new film beside bars before the window's size changes (Windows)

**Fixed.** The cubic ease in and out moves the window by under a pixel a frame for its first 20 ms. A fit eases out
only, quadratic (`morphEase`; `morph_ease`, `windows/app.rs`): half the bars are gone at 71 ms, 121 before. The mini
player's ways keep the ease in and out; `FPUI_MORPH_EASE=inout` gives it back to the fits.

## 111. A quarter of a second of black between two files (macOS)

**Fixed to about 190 ms** from 250–400. Two waits were for nothing: the page waited 80 ms for the dark's fade where it
is a cut (`present`, `curtain.svelte.ts`: a cut is waited for only for its paint, `FRAME_MS`; Windows does fade), and
40 ms for the shape to settle, whose three properties arrive within 0.1 ms of each other: 8 ms now
(`window-prefs.svelte.ts`). `FPUI_GLASS_CURTAIN_WAIT=fade` and `FPUI_GLASS_SHAPE_SETTLE=40` bring them back.

**Open:** from 2.39:1 to 9:16 the old film came back for 58–183 ms between the dark and the window's way, in 1 of 5
runs before and 1 of 13 after. The way holds mpv's drawable as it starts, and mpv had not presented the new file yet. A
count of frames presented since the file changed, as Windows has (`picturePresents`), would let the fit wait. Not
checked: Windows, a file from the network.

## 112. The new film beside bars before the window moves (macOS)

**Fixed** (`morph.m`). The easing of 110; and a fit waits for one display frame on time before its first step, not 85's
three: with none waited the steps stood up to 33 ms apart, with one 22–25. `FPUI_MORPH_EASE=inout` and
`FPUI_MORPH_FIT_SETTLE=3` put both back. **Left:** the page's change of file keeps the main thread busy, so a way still
has holds, up to 120 ms in all.

## 113. Black through a fullscreen change while a song plays

**Fixed.** The audio screen is part of the interface, which is away for the change. Its ground is drawn under the
interface too (`AudioGround.svelte`); on macOS, where the page is hidden, the host draws the same pixels over the video
layer (`set_wash`, `child.rs`), and on Windows 106's cover has the picture's mean color. An animation of a layer's
bounds resizes nothing inside it, so `fp_layer_move` animates the sublayers with it. Not checked: Windows, fullscreen
in a Space of its own, the casting screen's glow.

## 114. The first film of a session late, and black after mpv was made again (macOS)

**Fixed** (`mpv.rs`, `child.rs`). The render thread waited for the main one, which waited in a property read for mpv's
core, which waited for the render thread's first frame; only a timeout ended it. The render thread asks for the layer's
change and skips frames until it has landed, or 500 ms (`want_format`): 1080p 542 to 255 ms, 4K HDR 850 to 301.

`contents = nil` takes a `CAMetalLayer` off its drawables for good: the layer is emptied by presenting one black 1x1
drawable (`child::empty`). Presents in the log do not prove a picture; a capture does.

## 115. A film opened at launch shown in the default window first

**Fixed.** The decoder tells the shape 0.9 s after the window shows. Before the show the window takes the shape
remembered for the source (`rememberShape`), else the one in the file's header (`picture_shape.rs`: 0.1–1.5 ms, waited
for 120 ms at most), else its folder's. A torrent or a link opened later goes to a remembered shape under the dark
(`fitAhead`), and the picture corrects a wrong one. Not checked: Windows, a real torrent or link reopened, a slow disk,
a file whose pixel shape only the bitstream tells (the header says 1:1; the picture corrects it).

## 116. A dark band at a list's fading edge

**Avoided.** Skathi before 0.14 mixed a gradient to `transparent` through black. `ScrollFade.svelte` paints a solid
ground under an alpha mask, which mixes the same either way. Not checked on Windows.

## 117. A plugin's grid of cards drops frames as it is scrolled

**Improved:** frames over 12 ms in a 6 s scroll 63–88 to 10–36 (120 Hz). Skathi scrolls on the page's thread.

- Any property written marks its element for a restyle, the same value or not: a card that stays keeps its object
  (`Drawn`, `plugins/ui/cards.ts`), so its effects do not run.
- A read after a change lays the page out: `ScrollFade` measures at rest, and `scrollTop` is read once an event
  (`lib/scrolled.ts`).

**Left:** about 6 ms a frame is Skathi's, so a slower machine drops some. Not checked: Windows; `fp-shelf` was not
timed.

## 118. The picture stutters while other programs take every core (Windows)

**Fixed for hardware decoding** (`priority.rs`). mpv joins its drawing thread to the system's multimedia scheduler only
where it makes its own window. Here the render thread joins `Playback` itself, and mpv's VO thread is raised by it: the
update callback only notes which thread that is, since mpv forbids it to change the thread it runs on. `FPUI_MMCSS=0`
leaves both out. Frames dropped in 30 s of 4K under 32 busy threads on 16 processors, medians:

| | `FPUI_MMCSS=0` | now | with the viewer's switch |
|---|---|---|---|
| 24 fps, hardware | 20.5 | 0 | 0 |
| 60 fps, hardware | 72 | 2 | 0 |
| 60 fps, software | 284 | 9 | 1.5 |

The switch (Settings, Video; off) raises the whole process while something plays, which is what reaches FFmpeg's
threads. With the player as the active window nothing was dropped before either. **Left:** a shared disk, memory
running out and a busy GPU are no matter of priority. Not checked: fullscreen, when a frame reached the screen.

## 119. Cmd+Q skips what the page has to say before it goes (macOS)

**Fixed** (`macos/quit.rs`, `quit.m`; `onQuitAsked`, `host/app.ts`). Cmd+Q, the menu's and the Dock's Quit and an
update's restart ask no window, so what the page awaits before closing never ran. The first quit is held: the window
goes and mpv pauses at once (26), the page answers within 1.5 s, the host waits 2 s, and ends the process 8 s later if
the page still holds the main thread. The system's own quits are never held. Windows has no such way out. Not checked:
a real logout, an update from a packaged copy.

## 120. A clamped text that keeps its line breaks is cut at the edge

**Avoided.** Without `text-overflow: ellipsis` Skathi's clamp counts the wraps alone, and every paragraph after the
first is one cut line; `clamped-paragraphs.test.ts` asks for it. Not filed; the smallest case is
`<p style="width: 200px; white-space: pre-line; overflow: hidden; -webkit-line-clamp: 2">` with two paragraphs.

## 121. The wheel over the home's rails jumps beside a page that glides

**Fixed** (`step-glide.ts`). Skathi glides a wheel's notch over 120 ms since 0.14.1, and a rail cancels the wheel and
moves the page itself (69): what the page pays glides the same way, in the report's log too. A trackpad's deltas are
written whole. Not checked: a real mouse, Windows (a high-resolution wheel's part of a line is paid at once).

## 122. A mini player put away past the edge came back half the screen wide, once (macOS)

**Fixed, by the likely cause** (`mini_drag.m`). The system tiles a window dragged to a screen's edge. Its own calls for
that, made on the mini player's panel within 60 ms of a release past the edge, left it 864x486 on a 1728 pt screen;
from 130 ms on it recovered. The host moves the mini player itself now, so no drag of it is the system's to tile; a
menu's or a key's tiling is left as it is. **Open:** the viewer's pinch then no longer changed the size, which came
back in no run (that size is the largest a mini player takes, so only pinching in does anything).

## 123. The window snaps to the film's shape, goes back, then takes it smoothly

**Fixed** (`landing`, `window-prefs.svelte.ts`). The hold of the new shape was told while the way to it was still
running, and Skathi fits a window to a ratio the moment it is told. The hold, the minimum and the next fit wait for the
way's end: 0 of 24 openings on macOS, 0 of 42 on Windows, where it was 42 of 42. **Left:** a wrong guess (a folder with
films of two shapes) takes the whole way there and then the way back, 451–492 ms on Windows against 248–287; turning
from where the window stands would need the host. Not checked: the pixels (frames were read), a network source.

## 124. The settings scroll at half the display's rate over the home's cards

**Fixed.** Skathi drew a masked box as a group of its own in every frame of the window, even under a sheet that covers
it: 91 frames in a swipe where 178 were due. The home's rails fade under a gradient of the ground's color (`ground`,
`Rail.svelte`). A plugin's shelf keeps the mask, since paint would show as a band on its see-through sheet. The
engine's cause is fixed upstream (skathi#696, #697). Not checked: Windows, a real trackpad, what a plugin's shelves
cost.

## 125. Film frames are late while a glass menu is open inside the window (Windows)

**Open.** mpv's delayed frames a second at 240 Hz, a 1080p24 film: 2.7 with the menu in a window of its own (the
default) and AnimeJaNai's Balanced network; inside the window (`FPUI_GLASS_MENU=window`) 4.8 with no upscaler, 4.4–6.3
with the fast model, 14.3 with Balanced, 0–3 before it opens. About half of the frames then stay a refresh too long; a
film without sound runs 8 % slow, and with sound mpv cuts others short.

**Cause.** The host holds a frame before `Present` until the page has taken its copy for the glass (`wait_presented`,
`windows/backdrop.rs`, `FPUI_GLASS_SYNC=dwm-take`), on the thread that renders. A copy made while the network has the
card misses a refresh (4.8 ms against 0.8), and mpv is not told of the refreshes lost.

**Tried in the network's backend, without use:** 4 to 16 command lists, or one submission; a direct queue instead of a
compute one; mpv's device at a higher priority; a delayed start.

**Ways left:** `FPUI_GLASS_SYNC=dwm` has no late frames, and glass that may be a refresh behind the film: use it while
a network runs. Cleaner: the wait off the rendering thread, or the lost refreshes told to mpv. Not measured: 60 fps
films.

## 126. A menu level in its own window is drawn empty (macOS)

**Avoided; Skathi's, not reported.** The window opens at its full size with every pixel's alpha 0, its rows laid out
and answering. A margin of 0.5 px added to a good panel empties it, 0.25 or 1 px does not. A line height without a unit
makes such fractions (12.5px × 1.4), and the page gets rounded boxes, so a level cannot correct itself: everything a
level draws has line heights in whole px (`ContextRows.svelte`, `NeuralPack.svelte`), and text of another size in one
needs the same. Not checked: Windows, a scale that is not whole.

## 127. The film's place is black after a minimize (Windows)

**Fixed** (`windows/mpv.rs`). The way out of fullscreen ended when the window's corner moved, and a maximized window
has the fullscreen one's corner: the way never ended, and the next minimize, to (-32000, -32000), was taken for its end
and put the picture there for good. A way ends by the window's corner or its size, never by a minimize, and after 1 s
whatever happened (`fs_landed`, `landing`). A picture that stands elsewhere than placed for half a second is put back
(`stray`).

A window minimized during a way out came back broken, because Skathi 0.14.2 wrote the old style whole: the page waits
for it to be back first (`outOfMinimized`, `host/fullscreen.ts`; skathi#770, fixed). Not checked: a taskbar in view.

## 128. Fullscreen keeps the video's shape (macOS)

**Fixed** (`fullscreen.m`). AppKit must not fit the frame while the window fills the screen (`fp_constrain`). That
method was put on Skathi's window class with `class_addMethod`, which does nothing when the class has the name already,
and Skathi 0.15 brought its own `constrainFrameRect:toScreen:`: 1728x972 of 1728x1084. Every method of ours on that
class goes through `fp_override`, which replaces, hands back what was there and calls on to it. The four hooks of the
custom fullscreen animation call on to nothing, as Skathi 0.16 has none: **at every update of Skathi look whether it
has gained a method by a name used here.**
