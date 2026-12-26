---
paths:
  - "src-skathi/neural/**"
  - "src-skathi/scrub/**"
  - "src-skathi/shaders/**"
  - "src-skathi/patches/**"
  - "src-skathi/lua/**"
  - "src-skathi/src/neural_module.rs"
  - "src-skathi/src/{carry,hdr_choice}.rs"
  - "src-skathi/src/render_watch.rs"
  - "src-skathi/src/macos/{mpv,child,scrub,scrub_look,backdrop,vk,preview,preview_host,preview_layer,app}.rs"
  - "src-skathi/src/macos/{scrub,backdrop,unpremul,metal_library,present_stats,way_blur}.m"
  - "src-skathi/src/macos/kernels.metal"
  - "src-skathi/src/windows/{mpv,upscalers,gpu_choice,priority,pace,vsync_pace,tonemap,backdrop,preview,preview_host,preview_layer,app}.rs"
  - "src-skathi/src/windows/*.hlsl"
  - "src-skathi/app/src/host/{mpv,mpv-gate,neural,scrub,graphics,priority}.ts"
  - "src-skathi/app/src/lib/{motion,neural,neural-hint,upscale,gpu-choice,play-priority,mpv-idle,hdr-output,hdr-picture}.svelte.ts"
  - "src-skathi/app/src/lib/{upscale-plan,scrub-engine,gpu-choice}.ts"
  - "src-skathi/app/src/lib/player/{session,idle,filters}.ts"
  - "src-skathi/app/src/lib/boot.ts"
  - "src-skathi/app/src/lib/components/{NeuralPack,NeuralHint,RtxBadge}.svelte"
  - "src-skathi/app/src/lib/components/settings/VideoTab.svelte"
---

# Version 2: the picture

How mpv is run and drawn on both systems, the upscalers, the networks, smooth motion, the scrub engine.

## Modules

| Path (`src-skathi/`) | What lives there |
|---|---|
| `src/macos/child.rs`, `src/windows/mpv.rs` | mpv's render route: its picture in a layer under the page |
| `neural/` | AnimeJaNai behind `src/neural_module.rs` (`native:neural`) and libmpv's `fphost` filter: `pack.rs` the author's files and which one a picture is given, `onnx.rs` the file as steps, `engine.rs` scheduling, a backend a system; `neural-lab` measures it |
| `neural/src/motion/` | Smooth motion: RIFE (MIT, `models/`, built in) behind the filter `fpmotion`: `plan.rs` the rate and the moments. `motion-lab --judge` prints what tells a cut from movement; a threshold in `Said::verdict` is changed on its numbers |
| `scrub/`, `src/macos/scrub*.rs` | The scrub engine (macOS): VideoToolbox decodes asynchronously, every picture nearer to the playhead is given out; `scrub-lab` measures it. `scrub_look.rs` says with what colors and place, `scrub.m` and `kernels.metal` draw |

## Rules

- **The picture is drawn through `<sk-layer name="video">`; `<sk-surface>` is not used and not planned.** mpv draws at the window's own size (`FPUI_ROUTE` `child` on macOS, `sklayer` on Windows), so its scalers and shaders act and subtitles are sharp. The routes through `<sk-surface>` (`gl`, `split`, `element`, `video`) are references for measurements: nothing is built on them, and a problem seen only there is not fixed.
- **mpv is created on the first open, not at start.** `initPlayer` (`lib/player/session.ts`) only arms it; `startPlayer` creates it, called as early as an open is under way (the file dialog, the link box, a drag, a torrent's lookup), by onboarding's demo and the Audio tab's device list. A fresh mpv's first frame is 0.1–0.2 s later. So a read on the start screen needs a fallback, and a feature whose only source is mpv calls `startPlayer`. Before mpv exists `host/mpv-gate.ts` holds property writes (last value per name), lets `loadfile`/`loadlist` create it, drops other commands and refuses reads.
- **On macOS mpv ends after a minute of an idle start screen** (`mpv-idle.svelte.ts`; the reasons to keep it are in `player/idle.ts`, and a new way of opening something is one). It frees 13 MB and 115 wakeups a second. The render context goes before the handle. The next mpv gets every option that differed (`src/carry.rs`) except `HOSTS_OWN` (`src/macos/mpv.rs`), which its owner sets again. What is not an option (a script, an observer, a page-side cache) is set in `mpvStarted` and undone in `mpvLeaving` (`boot.ts`); host state pointing into mpv goes too (`child::set_kick`, `backdrop::forget`).
- **A system upscaler is offered only where the host found it, and a driver that says yes is not believed.** `systemUpscalers` decides the list; a record this machine lacks plays with nothing (`modeInForce`). NVIDIA's calls answer success with "RTX Video Enhancements" off, so it is asked with pixels (`systemUpscalersActive`, `src/windows/upscalers.rs`). One labeled filter (`@fpvpp`), its `scale` fitted once per file, no `format=`, never for an HDR source: each was a wrong picture. Off is turned on from the panel, on a press alone (`src/windows/nvidia_switch.rs`): NVIDIA's undocumented library, in a process of its own, written to only when it refuses an unknown id and reads the switch as the registry has it; the registry itself is read by the driver only at load. Not tried on Intel hardware. → [ROADMAP-v2, V2-28](../../docs/ROADMAP-v2.md)
- **RTX Video HDR goes in only while the picture goes out as HDR, with `@fpvppmax:format=max-luma=<peak>` right after `@fpvpp`**: mpv labels the converted picture 1000 nits, and a display below that tone-maps the whole of it down. The peak is the NVIDIA app's (`rtxHdrPeak`, 650 when unknown). `vppPeakFilter` derives it, and on the way out it is removed first, alone (`vfCommands`).
- **A downloaded network is the author's: the player does not carry, mirror or convert it for anybody.** AnimeJaNai is CC BY-NC-SA, which the GPL cannot pass on: no file of it in the repository, a package, a fixture or a server of ours. The host fetches it from his repository at a pinned commit and checks the sums (`neural/src/pack.rs`); the panel names author and license. `@fpneural` is first in `vf`. The light shader stands in only while the network is not to be had (`neuralOut`), never while it loads: compiling one for a second freezes the picture on Windows. → [ROADMAP-v2, V2-45](../../docs/ROADMAP-v2.md)
- **Smooth motion (`@fpmotion`) is the last filter, and only while the film plays.** A filter appended after it takes it out first (`motionStepAside`). On a pause it gives only the film's frames, and the first step forward after playing is an exact seek, because mpv may still hold drawn ones. mpv's `interpolation` is off meanwhile. Dolby Vision passes only over a base layer of its own (profile 8); a frame with an enhancement layer is refused (`dolbyvision`), a film whose layer is a track is kept out by the page, so the filter goes in once the tracks are read. → [ROADMAP-v2, V2-35](../../docs/ROADMAP-v2.md)
- **Under a seek gesture the picture is the scrub engine's (macOS, a local file), and it must be the one mpv would draw**: any difference is a flash at the release. `scrub_look.rs` works the colors out of mpv's properties and refuses what it cannot match (HLG, tone mapping, an unknown filter, an ICC profile). Anything new that changes mpv's picture is added there, drawn or refused, and checked with `frameplayer --scrub-selftest OUT_DIR [NAME=VALUE…] FILE…`. mpv gets one exact seek, where the gesture rests or ends (`lib/scrub-engine.ts`), and has the layer back with the first frame it *decoded* after `playback-restart`, never at the event. No lock is held over a call of the engine.
- **On Windows a device is made on the card the window is drawn on, never on the system's first.** The viewer's choice (`src/windows/gpu_choice.rs`, `graphics.json`, by PCI ids, from the next start) goes to Skathi as `SK_ADAPTER` in `Builder::prepare_data_dir`; everything else follows Skathi's device by LUID (`own_device`, `adapter_in_use()`, `on_card`). No `D3D11CreateDevice(None, …)`, no `EnumAdapters1(0)`: with two cards the answer is the other card's. A start that never presented a frame leaves `graphics.starting`, and the next is Automatic; the proof is a layer's `presented`, not Skathi's frame hook or `frame_submitted`. A window opened by another player is told its opener's card; the viewer's own `SK_ADAPTER` wins.
- **On Windows the threads that put the picture up are raised by our own hand** (`src/windows/priority.rs`): mpv joins MMCSS only for a window of its own. The render thread joins itself and raises mpv's VO thread; the update callback only says which thread that is, since mpv forbids it more. The whole process's priority is the viewer's switch, off by default, unused where `mpv.conf` has `priority`. → [KNOWN-ISSUES 118](../../src-skathi/KNOWN-ISSUES.md)
