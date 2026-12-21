# scrub: the pictures under a moving playhead

The player's engine for the seek gestures on macOS (docs/ROADMAP-v2.md, V2-42); what draws its pictures is `../src/macos/scrub.rs`. It reads a film by itself (H.264 and HEVC
in MP4 and MKV), decodes with VideoToolbox and gives out every picture that is nearer to the playhead than the last one.
How it works is at the head of each file, `src/lib.rs` first.

```bash
cd src-skathi/scrub
export FFMPEG_DIR=$PWD/../ffmpeg-macos LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib
export DYLD_FALLBACK_LIBRARY_PATH=$PWD/../lib CARGO_TARGET_DIR=/some/tmp/target-scrub
cargo test && cargo run --release -- FILE…            # jumps and drags, measured without a window
cargo run --release -- --places FILE                  # …and each place with the picture it ended on
```
