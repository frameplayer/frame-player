# neural: a film enlarged by a network the viewer downloaded

The engine behind the picture panel's best anime model (docs/ROADMAP.md, 42). It is a crate of its own so that it can be
built, tested and measured without the player. No network and no inference runtime comes with it: `src/pack.rs` names the
author's files, the host downloads them when the viewer asks (`../src/neural_module.rs`).

| File | What it does |
|---|---|
| `pack.rs` | The networks, their sums, which one a picture and a machine are given |
| `onnx.rs` | The author's file into a short list of steps; anything unknown is refused |
| `engine.rs` | The frames on their way: loading, timing, one or two engines, too slow |
| `filter.rs` | The other side of libmpv's `fphost` filter (`../patches/mpv-fphost.diff`) |
| `mlpackage.rs`, `macos/` | macOS: the list as CoreML's own package, run on the neural engine and the GPU at once |
| `windows/` | Windows: the list as a DirectML graph, on the player's own graphics card |

```bash
cd src-skathi/neural
cargo test
cargo run --release -- MODELS_DIR 1920x1080 240                 # which network, and what a frame costs
cargo run --release -- MODELS_DIR 1920x1080 --yuv IN.yuv OUT.yuv  # yuv420p in, yuv420p10le of twice the size out
```

Measured on an M3 Max (macOS 26.5), milliseconds a frame through the whole path:

| Source | Network | Neural engine | Both |
|---|---|---|---|
| 1920×1080 | Performance | 43 | 23.8 |
| 1920×1080 | Balanced | 86 | 46 |
| 1280×720 | Performance | 21 | |
| 720×480 | SD | 51 | 21.9 |

On Windows the whole path stays on the card, and an RTX 5080 has room for the better network: in the player 1920×1080 with
Balanced takes 15.3 ms, 1280×720 with Balanced 7 to 9, 640×480 with the SD one 9.5. DirectML is the system's; where that is
older than feature level 2.1 (Windows 10) the pack brings Microsoft's own `DirectML.dll` with it, checked like the networks.
