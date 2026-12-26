---
paths:
  - "src/routes/+page.svelte"
  - "src/lib/bridge.svelte.ts"
  - "src/lib/seekbar.svelte.ts"
  - "src/lib/player.svelte.ts"
  - "src/lib/player/**"
  - "src/lib/playback.svelte.ts"
  - "src/lib/seek.svelte.ts"
  - "src/lib/seek-steps.svelte.ts"
  - "src/lib/playlist.svelte.ts"
  - "src/lib/frame-step*.ts"
  - "src/lib/step-engine.svelte.ts"
  - "src/lib/endscreen.svelte.ts"
  - "src/lib/crop*.ts"
  - "src/lib/picture-adjust.svelte.ts"
  - "src/lib/upscale*.ts"
  - "src/lib/now-playing.svelte.ts"
  - "src/lib/audio-screen.svelte.ts"
  - "src/lib/music.ts"
  - "src/lib/components/AudioScreen.svelte"
  - "src-tauri/src/audio_meta.rs"
  - "src/lib/audio-output.svelte.ts"
  - "src/lib/mediainfo.ts"
  - "src/lib/screenshot.ts"
  - "src/lib/zoom*.ts"
  - "src/lib/components/MediaInfoDialog.svelte"
  - "src/lib/components/SkipButton.svelte"
  - "src/lib/components/ChapterMenu.svelte"
  - "src/lib/components/QueueMenu.svelte"
  - "src/lib/components/EndScreen.svelte"
  - "src/lib/components/SeekBar.svelte"
  - "src/lib/components/Osc.svelte"
  - "src-tauri/src/frame_step.rs"
  - "src-tauri/src/step_engine.rs"
  - "src-tauri/src/crop.rs"
  - "src-tauri/src/now_playing.rs"
  - "src-tauri/src/audio_output.rs"
  - "src-tauri/src/screenshot.rs"
  - "src-tauri/lua/**"
  - "src-tauri/shaders/**"
  - "src-skathi/app/src/routes/+page.svelte"
  - "src-skathi/app/src/lib/bridge.svelte.ts"
  - "src-skathi/app/src/lib/seekbar.svelte.ts"
  - "src-skathi/app/src/lib/player.svelte.ts"
  - "src-skathi/app/src/lib/player/**"
  - "src-skathi/app/src/lib/playback.svelte.ts"
  - "src-skathi/app/src/lib/seek.svelte.ts"
  - "src-skathi/app/src/lib/seek-steps.svelte.ts"
  - "src-skathi/app/src/lib/undo*.ts"
  - "src-skathi/app/src/lib/playlist.svelte.ts"
  - "src-skathi/app/src/lib/frame-step*.ts"
  - "src-skathi/app/src/lib/step-engine.svelte.ts"
  - "src-skathi/app/src/lib/endscreen.svelte.ts"
  - "src-skathi/app/src/lib/skip-*.ts"
  - "src-skathi/src/skip_times.rs"
  - "src-skathi/app/src/lib/crop*.ts"
  - "src-skathi/app/src/lib/picture-adjust.svelte.ts"
  - "src-skathi/app/src/lib/upscale*.ts"
  - "src-skathi/app/src/lib/now-playing.svelte.ts"
  - "src-skathi/app/src/lib/audio-screen.svelte.ts"
  - "src-skathi/app/src/lib/music.ts"
  - "src-skathi/app/src/lib/components/AudioScreen.svelte"
  - "src-skathi/app/src/lib/audio-output.svelte.ts"
  - "src-skathi/app/src/lib/mediainfo.ts"
  - "src-skathi/app/src/lib/screenshot.ts"
  - "src-skathi/app/src/lib/zoom*.ts"
  - "src-skathi/app/src/lib/components/MediaInfoDialog.svelte"
  - "src-skathi/app/src/lib/components/SkipButton.svelte"
  - "src-skathi/app/src/lib/components/ChapterMenu.svelte"
  - "src-skathi/app/src/lib/components/QueueMenu.svelte"
  - "src-skathi/app/src/lib/components/EndScreen.svelte"
  - "src-skathi/app/src/lib/components/SeekBar.svelte"
  - "src-skathi/app/src/lib/components/Osc.svelte"
---

# mpv-playback — the short form

The short form of [`docs/rules/mpv-playback.md`](../../docs/rules/mpv-playback.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** Everything said about mpv's properties, events and seeking holds for both pages: version 2's page calls `src-skathi/app/src/host/mpv.ts` (the same verbs, four formats and no `node`), which goes to the host's `native:mpv`. What is said about the wrapper's own crashes, the `wid` embedding and `src-tauri/` Rust is version 1's; version 2 draws through mpv's render API (`v2-picture.md`). **Version 2's host runs every call into mpv on the page's thread** (`mpv_command`), and mpv's core takes it only between two steps of its work, so a call made while mpv is busy holds the page: a gesture's preview seek is in flight until its frame is there (`playback-restart`, or `DRAG_LAND_MS`), not until the command returned, and the 1 s resync waits while a seek gesture runs (`src-skathi/KNOWN-ISSUES.md` 66; `kdrag` of `FPUI_GLASS_SEQ` measures a drag). The flags are version 1's: keyframe previews on a slow file, the release exact. **Precise seeking** (version 2): the held seekbar's drag is relative from the press, and a pointer taken above the bar moves the playhead by `preciseFactor` of its own movement (1 at the bar, falling by a constant ratio per pixel to 0.1 at 200px; `precise-seek.ts`, tested), in the bar and the mini player alike; the release is the drag's place, a plain click the pointer's. Held, the popup shows the time and the hint (`seek.precise_hint`) and no frame, and no thumbnail is asked for: the picture is the frame. `src-tauri/lua/` and `src-tauri/shaders/` are shipped by both. The paths in the tables below are version 1's; version 2's file has the same name under `src-skathi/app/src/`. A change made in one page is not made in the other by itself (`CLAUDE.md`, "Two generations").

## Modules

| Path | What lives there |
|---|---|
| `src/lib/playback.svelte.ts` | **Playback as one thing, whichever machine is decoding it.** Position, duration, paused, volume, the current chapter and a `can` record of what the session supports, plus the verbs (`togglePause`, `seekBy`, `seekFraction`, `jumpToChapter`, `stepChapter`, `advance`, `openEntry`, `setVolume`, `nudgeVolume`, `toggleMute`) that route themselves. It exists because the rule "while `cast.remote`, read `cast.time` rather than mpv's" is one that has to be *remembered*, and forgetting it is silent: mpv is parked **paused** on the frame it handed over, so its mirrors do not look wrong, they look frozen at a plausible value. Two things it deliberately does not do. It does not cover the **seekbar gesture**: a local drag is a stream of preview seeks with the exact/keyframe probe behind it and a remote one is a single command on release, so hiding that would leave the caller unable to see what a gesture costs — those branches stay written out in `seek.svelte.ts`, which therefore stays *below* this module (importing it there is a cycle through `step-engine`). And it does not route hotkeys case by case: `CAST_BEHAVIOR` is a `Record<ActionId, …>`, so **a new action is a compile error until somebody classifies it** — the same device as `SKIP_LABEL`, and the answer to a bug class that was entirely omissions. Everything routable is a verb rather than a table entry, because a verb serves the buttons and the menus as well as the key; `refusedBySession` only says no |
| `src/lib/seek.svelte.ts` | Everything that moves the playhead — seekbar drag, wheel scrub, arrows, digit jumps — and the per-file exact/keyframe probe they share. Moved as one unit on purpose: this is the most invariant-dense code in the player and the least covered by tests. It reaches the frame-stepper through `initSeek` hooks so it need not know the sidecar exists |
| `src/lib/player.svelte.ts` + `src/lib/player/` | mpv state mirrors, `initPlayer` (options + observers + events), commands, tracks, file loading. Knows nothing about the UI; the page subscribes through hooks. `player.svelte.ts` is the public face and only re-exports — every importer goes through it — and the code is one module per seam under `player/`, dependencies running one way: `state.svelte.ts` (`player` and its types) at the bottom; `files.ts` (extensions, network sources, external-track folders), `filters.ts` (`@fpnorm`, the SDR color mode, the viewer's mpv.conf keys), `tracks.ts` (`readList`, tracks, `matchTrack`), `chapters.ts` (chapters, `skipKind`); `mirrors.ts` (`OBSERVED`, `RESYNC`, the one `applyProperty`, `resyncState`, `positionNow` and the waits the event path releases); `commands.ts` (playback, repeat, speed, delays, A–B, picture geometry); `ytdlp.svelte.ts`; and `session.ts` (`initPlayer`, its hooks, `loadFiles` — together because both read the hooks) at the top. Nothing under `player/` imports the public face |
| `src/lib/frame-step.svelte.ts`, `frame-step-plan.ts` + `src-tauri/src/frame_step.rs` | Frame stepping as it ships: the session (software decoding while stepping, backward decoding on slow files, handing mpv back before any seek or play), the budget and landing arithmetic (pure, tested), and the probe that measures the groups around a position and the machine's memory. See the frame-stepping line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src-tauri/src/step_engine.rs` | FFmpeg sidecar frame-stepper (GOP ring). **Disabled** via `USE_STEP_ENGINE=false` in step-engine.svelte.ts, which hands every step to `frame-step.svelte.ts`; kept working + smoke-tested |
| `src-tauri/src/crop.rs` + `src/lib/crop.svelte.ts` | Removing baked-in black bars (ROADMAP 34): `crop.rs` measures the luma plane of keyframes from across the file (pure, unit-tested), `crop_detect` in thumb_service.rs feeds it, and the frontend turns the answer — or a named shape, via `crop-geometry.ts` — into `video-crop`; the mode is kept for the playlist and each file measures or computes its own rectangle. See the picture-geometry line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src/lib/picture-adjust.svelte.ts` | Brightness, contrast, saturation, gamma and hue (ROADMAP 36): five sliders in the context menu's picture panel that turn both menus see-through while dragged (the global ones again under Settings → Video), three scopes (this file, its playlist, every file; the narrowest one with a record wins, and moving onto a scope holding other values asks which set survives), the bars kept away while a slider is in use (`chrome.tuning`), and eight unbound hotkeys plus `C` for the panel. See the line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src/lib/upscale.svelte.ts`, `upscale-plan.ts` | The upscaler (ROADMAP 38): a neural-network shader from `src-tauri/shaders/` chosen per file or per playlist in the picture panel, plus one unbound hotkey. `upscale-plan.ts` is the pure half — the modes, each shader's threshold, the ratio the shaders themselves test (from the `osd-dimensions/*` mirrors) and the scope resolution — and is tested. See the upscaler line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src-tauri/src/now_playing.rs` + `src/lib/now-playing.svelte.ts` | Now Playing on macOS: the Control Center entry, the keyboard's play/pause key, the AirPods' pause. The frontend reports what plays, the native side hands it to MediaPlayer and sends the system's commands back as an event. See the Now Playing line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src/lib/audio-screen.svelte.ts`, `music.ts`, `components/AudioScreen.svelte` + `src-tauri/src/audio_meta.rs` | An audio file played as music (ROADMAP 39): when a file counts as one, its screen (cover, tags, the `.lrc` line from `sub-text`), the album playing on through mpv's own `keep-open=yes` per file, the folder queued in tag order (`albumOrder`, pure and tested) and the cover read from the header or the folder in Rust. See the audio-file line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src-tauri/src/audio_output.rs` + `src/lib/audio-output.svelte.ts` | A sound offset per output device, for the lag of a Bluetooth speaker: which device the system plays through (polled natively, since mpv on `auto` does not say), the offsets kept per device, and the one rule that `audio-delay` holds file delay + device offset with `tracks.svelte.ts` keeping the halves apart. See the line in [rules/mpv-playback](../../docs/rules/mpv-playback.md) |
| `src/lib/bridge.svelte.ts`, `seekbar.svelte.ts` | What the page used to call the "bridge between mpv state and the page": `playerHooks` (what `initPlayer` is handed — `beforeLoad`, `property`, `fileLoaded`, `playbackRestart` and the rest), the Windows taskbar's progress, and `initCastFollow` (the seekbar and the taskbar following the television). `seekbar` is what the bar draws besides the playhead: chapter notches, the A–B band, the hover chapter and the preview's last real shape |
| `src-tauri/src/screenshot.rs` | Frame export: destination dir (created on demand), temp path + clipboard hand-off. mpv writes the PNG; this only supplies what mpv cannot do |
| `src-tauri/lua/zoompan.lua`, `sublines.lua` | Atomic zoom+pan on mpv's core thread; the second subtitle drawn on mpv's OSD, and where both subtitle lines are, for the handles that drag them (see the second-subtitle and lift lines in [rules/tracks-and-subtitles](../../docs/rules/tracks-and-subtitles.md)). Both copied next to the dev exe by build.rs and bundled via resources; reached only with `script-message-to` |

## Rules

- **On Windows the `wid` is ours, an HWND's 32 bits as an unsigned number — never the plugin's.** The plugin passes `hwnd as i64`, a handle with bit 31 set arrives sign-extended and negative, and mpv answers a negative `wid` with a window of its own: the picture in "<file> - mpv", the player empty (issue 67). `mpv_wid` in lib.rs → `initialOptions`. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **The end of a file is a moment the player owns, and that is a deliberate inversion.** `keep-open=always` (not mpv's `yes`, which stops only on the LAST playlist entry and advances silently everywhere else) parks mpv on the final … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **A file's name in the queue comes from three places, and only the third costs anything.** mpv fills `playlist/N/title` from `media-title`, but **only for entries it has actually opened** — so everything ahead of the playhead was … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **A queue is built from one opened file, never from several.** Dropping five files is an explicit selection and stays exactly what was given; opening a single episode is the case where the rest of the folder is wanted. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2: a queue the viewer puts together holds what mpv cannot open, and mpv is never given it.** A torrent's file waits as `queued://torrent/…` in `playlist.before` / `after` (indexes under −1), and mpv holds the stretch up to the nearest one: walk `playlist.all` and `neighbor`, never mpv's count. `queue-mix.svelte.ts` opens an entry at its turn, says a dead one and passes over it once (`failedFilms`), steps in after mpv's own forward skip only where mpv is idle, and brings back the film a dead entry was picked over (`comeBack`). Entries are compared by `waitingPath`, never by a loopback address; every way to another entry claims the player before its first wait (`claimQueue`, `claimStep`), and what writes a queue asks `hasTheList(run)`, not `run.stale`; a preparation is applied to the queue as it is when it ends. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **An audio file is the one exception to the end of a file, and it is decided per file.** No picture but cover art (`albumart`) → the web view's screen, `file-local-options/keep-open=yes` + `prefetch-playlist` so the album plays on gaplessly (not while casting, in a room, or with auto-advance off), `audio-display=no` so mpv never makes the cover the video; the tags wait until the tracks are read for *this* file, and a song (`isSong`, under 20 min) stays out of the position store. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Seek flags are a performance contract, not a detail**: `hr-seek=yes` makes any seek without an explicit flag *exact*, and that cost is a property of the **file** — so it is probed once per file (`issueSeek` times the first one, `fileSlowSeek`/`wantExact()` decide from then on, `resetSeekProbe()` on `path`), never switched mid-gesture. **Version 2** (`seek-cost.ts`): the cost is timed to `playback-restart`, never to the command's return, which is immediate on every file; links, a seek another one followed and the last second do not count; and a drag faster than 30 s of film a second shows keyframes on any file, exact at rest and on release. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2 on macOS: where the scrub engine takes the film, a gesture sends mpv one seek.** `engine.go` stands in for the previews of a drag and of the wheel, and `engine.end(sent)` closes every way out of a gesture (release, cancel, the wheel's rest): a gesture that ends without it leaves the engine's picture over mpv's. mpv stands still meanwhile, so it is paused for the gesture, the wheel's too (`holdForEngine`): playing on, it reached the end of the film under the hand. **A press of a seek key does not pause**: `engineJump` shows the exact picture (`step`, none on the way) and sends mpv one absolute seek from `whereNow()`, not from the mirror, which is behind when the next press comes. A key's repeats are the wheel's scrub under `keyHeld` (`holdSeek`), ended by the release, any other press, a blur or `KEY_LOST_MS`, never by the wheel's 180 ms: a key may repeat slower. Not in an A–B loop, where a key's steps go round. Where it answers no, the previews of `wantExact` are what runs, and each repeat is a seek. → [v2-picture](v2-picture.md)
- **Frame stepping goes through mpv, made fast in two moves that mpv itself undoes at the next file.** A step back takes the decoder to software for the session (hardware is 2–10× slower at a one-frame seek) and gives it back only while paused, so our play controls wait for it before unpausing (during playback a hardware AV1/VP9 decoder fails on mid-group packets and mpv stays in software, at 3–4× the power); from the second step back in a row on a slow file on this disk (local, or a torrent — one still downloading only where its map of arrived bytes covers the groups being decoded, since a hole reads back as zeros), mpv decodes backward (`play-direction=backward`) with the audio track off, inside a memory budget, with every landing checked because an overflow is silent; the track comes back only after the turn forward, or it lands on the next keyframe. All of it through `file-local-options/`, and every seek goes through `frameStepBeforeSeek` first, because turning the direction queues a seek that would replace the viewer's. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Frame export and external tracks go through mpv, not around it.** `screenshot-to-file` keeps exactly what the VO decoded, HDR tone mapping included — which is precisely what the StepEngine canvas path got wrong, so do not … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Every list property is read through sub-properties, and they do not all behave alike.** `track-list`, `chapter-list`, `playlist` and `audio-device-list` are all implemented on mpv's side by the same helper, which exposes … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **"Skip intro" matches the whole chapter title, never a substring.** `skipKind()` offers a skip button for the first `SKIP_WINDOW` seconds of a chapter that names itself an opening, a recap, a preview, a trailer, the credits or … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2: the skip button's countdown starts for an offer the film played into, whenever the offer appears.** `autoStep` asks where playback last landed (`travelStep`: mpv's `playback-restart`, and a jump larger than what could have played since the last report), not whether the position was met in the offer's first seconds: openings and credits found by search, a next file, a closed menu all bring the button late. A seek into the offer, a key, a press, the wheel, a menu leave the plain button for the rest of the file, and every such decision is a `[skip]` line in the log. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2: when a skip takes itself is `waitFor`'s to say (`skip-rules.ts`), from the general to the particular.** Two waits in Settings, openings with recaps and credits, 0 for at once and null for the button; openings keep the button by default. A season's first episode keeps its opening (`keepFirstIntro`), over the series' own choice too; that choice ("Always in this series", `skip-notice.svelte.ts`) lives in the folder's track record and so under the history's rules. A skip at once happens once in a file: seeking back to the place plays it, and so does landing on it; nothing is taken under a drag, nor by the last file's chapters (`chaptersOf`). → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2: marks made by other viewers (IntroDB, AniSkip) stand behind chapters, a plugin's marks and the player's own search, and only AniSkip's openings may take themselves.** They fill a kind the file gives nothing for (`skip-databases.svelte.ts`, `src-skathi/src/skip_times.rs`, `listedBesideChapters` in `endscreen.svelte.ts`), and `waitFor` lets only AniSkip's openings and recaps take themselves (after exactly the wait the viewer set, "at once" included, and only when they set one): some marks are wrong, and a wrong jump takes a scene. A mark is held against this file's length, and an episode whose numbering is ambiguous is not looked up. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Version 2: undo takes back what the viewer did, not what mpv reports.** The gestures write their own entries (`noteSeek` in `playback`'s verbs and where a drag or a scrub ends; `undo-log.ts`), one per gesture, from where playback was before it; the reconciler, the A–B loop, a resume and the casting hand-over write none. A new way of moving the playhead by hand has to call `noteSeek`. Every entry is tied to a source (`sourceId`) and never applied to another file; a film comes back through the ordinary open, writes nothing to the history, and the list is in memory only and drops what the history forgets. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **The media info panel is a live readout, not a snapshot, and half of it is legitimately missing.** Every field comes from a plain `getProperty` — measured on a 4K HEVC file, `video-codec` gives the readable name ("H.265 / … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Picture geometry is per file, and reset only if we touched it; the crop is the one part remembered — its mode per playlist, its rectangle per file.** `video-rotate`, `video-aspect-override` and `panscan` are global mpv options: a phone clip turned upright stays turned for the next episode, so they are reset on … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **The A–B loop is mpv's to run; ours only to mark.** Both points set means mpv loops the segment by itself — measured, playback stays inside the range and wraps without anything watching the position. The marks are placed by mpv's `ab-loop` command, never written from `player.timePos`: the mirror is behind, and a B in mpv's past leaves the loop off. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Volume leveling is a labeled `af` filter, and its state is ours.** `af add @fpnorm:lavfi=[dynaudnorm=…]` / `af remove @fpnorm` — the label is what lets it be removed again without touching an `af` line from the user's own … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **SDR color on macOS is a choice between two curves, and ICC is not part of either.** "As in macOS" is `@fpsdr:format=gamma=gamma2.2` + `gamma-factor` + `target-trc=srgb` + `treat-srgb-as-power22=no`, only while `video-params/gamma` is `bt.1886`; `icc-profile-auto` would color-manage the picture a second time. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **`hwdec-current` is shown in the settings footer** — a silent fallback to software decoding is otherwise invisible and is the first thing to check when seeking feels slow.
- **An `end-file` error is not a failed attempt.** mpv's ytdl hook raises one on the way to succeeding — it opens the URL, gives up on it and loads what yt-dlp resolved instead — and playlist transitions do the same. Reporting on the event threw an error dialog over videos that were about to play, which is worse than saying nothing. The verdict now waits `LOAD_FAIL_GRACE` and `onFileLoaded` cancels it: if anything opened, whatever failed on the way was a step and not an outcome.
- **Picture adjustments have three scopes and the narrowest one with a record wins.** File, then playlist (`folderScopeKey`), then every file; widening a choice deletes the narrower records for this source. The four equalizer options leak across `loadfile` like the rest, so each file gets all four explicitly. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **The upscaler runs only when the picture is drawn larger than it was decoded, and says so when it is not.** Three shaders in `src-tauri/shaders/` — ArtCNN C4F16 DS for video, Anime4K CNN M for animation, Anime4K GAN x2 M for `strong`, the only one that invents texture and therefore only for sources up to 720p (`STRONG_MAX`; above it, `video`); each pass's `//!WHEN` compares the picture's part inside the window with the whole decoded plane — crop and zoom do not count — and `upscaleRatio` repeats the test for the panel. File and playlist scopes, the file winning, no global one (version 2: a third, everything from the plugin a film is of, the widest; `resolveUpscale` / `upscaleWrites`, and Off is stored wherever a wider scope would turn something on); `glsl-shaders` leaks across `loadfile`, so every file gets its list, and an mpv.conf list is left alone. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Now Playing on macOS is the player's own, and mpv's is switched off.** mpv's never learns what plays under libmpv (its event helper wants mpv.app), so `input-media-keys=no` and `now_playing.rs` + `now-playing.svelte.ts`: facts down through `now_playing_set`, commands up as `frameplayer://remote` into `playback`'s verbs. Version 2 does the same on Windows through `navigator.mediaSession` (`host/media-listing.ts`), with mpv's own `media-controls=no` there. → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Anything mpv keeps across a file change is a leak waiting to be noticed.** `video-rotate`, `video-aspect-override`, `panscan`, the A–B loop points and — measured — **`sub-delay`, `audio-delay` and `sub-speed`** all survive a `loadfile`, so … → [mpv-playback](../../docs/rules/mpv-playback.md)
- **Speed moves on a fixed ladder, not by a factor.** `SPEED_LADDER` (speed.ts: 0.25 … 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4) is where `[`/`]`, the wheel and every other step land; ×1.25 gave 1.56 and 1.95, which read as a bug. An off-ladder speed (a room's correction, the viewer's mpv.conf) steps to the nearest rung in the direction asked. Every change goes through `playback.setSpeed`, which tells a room — the context menu's speed row used to set mpv directly and a room never heard of it.
- **A held speed has one owner and always an end (version 2).** `playback.holdSpeed` plays at 2× (one rung up from 2× or above) and `releaseSpeed` goes back; the pill that says so reads `heldSpeed()`, which is null whenever nothing plays faster (a pause, the film's end, a television, a room), whatever the key does; a speed chosen meanwhile (`setSpeed`) ends the hold with nothing to undo. Not while paused, casting or in a room. The gestures are input's: the `speed_hold` key, and a press on the picture held 500 ms without moving 5 px, whose click is then swallowed. Every way a release can be lost ends it too: the window's blur, `pointercancel`, and on macOS the modifier's keyup, since AppKit sends none for a letter while ⌘ is down.

