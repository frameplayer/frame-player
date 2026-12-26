# macOS

What the platform makes different, mostly for version 1, whose mpv draws into a view behind a transparent web view. The
rules are in [`rules/window.md`](rules/window.md) and [`rules/build-and-release.md`](rules/build-and-release.md). The
longer text was here until commit `e94526e3` (`git show e94526e3:docs/macos.md`).

## Stock mpv cannot embed on macOS

`--wid` is read by mpv's X11, Windows and Android backends and nowhere in `video/out/mac/`. mpv accepts the option,
stores it, says nothing, and opens a window of its own. Everything else of the stack works there; only the pixels land in
the wrong window.

## The patch

`patches/mpv-<version>-macos-wid-embedding.patch` puts the `NSView` mpv already renders into inside the host's window.
Built by `scripts/build-macos-libs.sh`.

| File | Change |
|---|---|
| `video/out/mac/common.swift` | `--wid` resolved to an `NSView`; mpv's view added as its bottom subview; observers for size, scale and screen, since there is no window delegate; no `initApp()`, so the host keeps its Dock icon and menu bar; no window geometry |
| `video/out/mac_common.swift` | Visibility and backing changes read from the host window; a guard against a second initialization |
| `video/out/vulkan/context_mac.m` | The size comes from the view |
| `DOCS/man/options.rst` | The macOS case |

What an update of the patch has to keep:

- **The Vulkan context takes its size from the view, in backing pixels.** Stock code returns early without a window of
  its own, and the surface never resizes. Backing pixels are what makes Retina right.
- **The first initialization is an explicit flag.** "No window yet" is always true when embedded, and every new file
  would add another view.
- **Window geometry is skipped**, or one frame is drawn at the screen's scale at each reconfiguration.

`gpu-next`, Metal, VideoToolbox and HDR tone mapping behave as in mpv proper.

## The CoreAudio backport

**Deleted with the move to mpv 0.42.0, which carries the fix**
([mpv#18383](https://github.com/mpv-player/mpv/pull/18383)). Kept here for the day the signature comes back.

**The signature:** the player closes by itself, some minutes in. `EXC_BAD_ACCESS` at `0x0` in `mp_msg_va`, called from
`hotplug_cb`, under `HALSystem::ObjectsPublishedAndDied`: an audio device appeared or went away.

**The mechanism:** mpv 0.41 registered its device listener before it set up the AudioUnit and left it registered when
that failed, so the next change of the device list called into freed memory. On macOS 27 the setup failed on every device
(`-50`, [mpv#18384](https://github.com/mpv-player/mpv/issues/18384)) and playback went on through AVFoundation. mpv 0.42
has that fix too ([mpv#18679](https://github.com/mpv-player/mpv/pull/18679)). **Neither was checked on macOS 27.**

**The harness:** a build with the failure injected, under AddressSanitizer, while a program makes and destroys *private*
aggregate devices, whose notifications reach that process and no other. It gave the report's stack frame for frame.

**Measured and not shipped:** a guard against a notification that arrives after its listener was removed. On macOS 26.5
none ever did (0 of 9 355 calls), and removing a listener seems to wait for one that is running. On macOS 27, whose
notification path differs, this is the first thing to measure if the crash returns.

## Library loading

The wrapper opens `libmpv.dylib` by its bare name, so libmpv has to lie beside it. `DYLD_LIBRARY_PATH` is no way around
that: a system-protected shell strips every `DYLD_*` variable. `scripts/bundle-macos-libs.sh` makes the set (about 50
libraries) self-contained, and two of its rules came from real failures:

- **`@loader_path` is the only run path a library has.** The build leaves others (ten in libmpv), and dyld takes the
  first file that exists: a machine with the same Homebrew formulae loaded Homebrew's libplacebo, libass and lcms2. A
  signed release escapes only because library validation refuses another team's library. A `dlopen` test cannot see it
  where Homebrew is installed; `DYLD_PRINT_LIBRARIES` can.
- **The closure follows `@rpath` and `@loader_path` names too.** Homebrew's libbrotlidec names its neighbor through
  `@rpath`; the set shipped one without the other, and FreeType, libass and libmpv could not load elsewhere.

**Inside the bundle the executable is in `Contents/MacOS` and the libraries in `Contents/Resources/lib`**; in a
development build they are side by side. What looks for a bundled file has to know both.

## Window chrome

**Never move the traffic lights by hand; grow the title bar** with an empty toolbar in the unified style. The system sets
the buttons back at every relayout of the title bar, their hover comes from tracking areas and not from their frames, and
a tracking area replaced by a correct copy kills the hover. How the toolbar comes off for fullscreen is in
[`rules/window.md`](rules/window.md).

- The window is forced to the dark appearance: under a light theme the frame view draws a bright line along its top edge.
- It has an opaque background color, so that the desktop does not show before the first composite, but not
  `setOpaque(true)`, which costs the rounded corners and the shadow.

## Floating over another application's fullscreen

Decided by the window's class: an `NSPanel` **with** the non-activating style bit reaches that space at the ordinary
floating level. A plain window does not at any level, and either half alone fails. The window is promoted by a change of
its class, which is sound because `NSPanel` adds no storage (the size is checked at run time). What follows from it is in
[`rules/window.md`](rules/window.md). Tucking into a corner as the system's own panel does would need a private
controller.

## Permissions

**Since macOS 15 a process without the Local Network permission has its multicast dropped in silence**, while the
system's own resolver still sees devices. Anything that discovers has to be measured from inside the application, and
only a bundled build can be given the permission.

- **The prompt has to explain itself**: `NSLocalNetworkUsageDescription` and `NSBonjourServices` in
  `src-tauri/Info.plist`.
- **It is answered after the search began**, and a socket refused meanwhile stays refused. Discovery is made again, not
  retried, and the panel does not report failure while a prompt may be on screen.

## A trackpad pinch without a trackpad

How to test the pinch rule ([`rules/window.md`](rules/window.md)) in process:

- A `CGEvent` of type `29`, with integer field `110` = `8`, double field `113` = the magnification and integer field
  `132` = the phase (`1` began, `2` changed, `4` ended), turned into an `NSEvent` with `eventWithCGEvent:`, is a genuine
  `NSEventTypeMagnify`. The event's `flags` carry the modifiers.
- Post it with `postEvent:atStart:`. It has no window and AppKit drops it, so a local monitor hands it to the window with
  `sendEvent:` and returns nil. For window point (400, 250) the CG point is `(400, displayHeight − 250)`. A point in the
  title bar reaches no DOM node.
- `CGEventPost` to the HID tap delivers nothing without Accessibility, and `beginGesture` / `endGesture` never arrive.

## Testing

A test binary in a target folder of its own cannot find the bundled libraries: set
`DYLD_FALLBACK_LIBRARY_PATH=$PWD/lib`. The Cargo configuration names Windows paths, so a bare `cargo` on macOS needs
`FFMPEG_DIR` and `LIBCLANG_PATH` as well (CLAUDE.md, "Commands").
