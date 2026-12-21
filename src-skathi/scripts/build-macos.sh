#!/bin/sh
# Builds version 2 on macOS: the page's packages, the payload, the executable.
#   src-skathi/scripts/build-macos.sh            payload + exe (release)
#   src-skathi/scripts/build-macos.sh exe        the exe only
#   src-skathi/scripts/build-macos.sh payload    the payload only
# Needs the FFmpeg SDK at `src-skathi/ffmpeg-macos` (scripts/build-macos-libs-v2.sh makes it);
# FFMPEG_DIR overrides where it is. CARGO_TARGET_DIR is honoured.
# FP_VERSION=2.0.0-beta.N is the version written into the payload, the one the settings show
# (payload-version.mjs); unset, it is sk.config.json's. bundle-macos.sh refuses any other number.
# FP_SYMBOLS=1 also leaves the executable's symbols beside it (target/release/frameplayer.dSYM), which
# the release uploads for crash reports to be read with (src/crash.rs); the executable is the same size.
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
what=${1:-all}

export FFMPEG_DIR=${FFMPEG_DIR:-$here/ffmpeg-macos}
export LIBCLANG_PATH=${LIBCLANG_PATH:-/Library/Developer/CommandLineTools/usr/lib}
# The floor the bundle declares (LSMinimumSystemVersion in bundle-macos.sh), so the compiler holds
# the code to what it will run on: under 13.0 every CADisplayLink (macOS 14) was a warning.
export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-15.0}

if [ "$what" != exe ]; then
  (cd "$here/app" && bun install --frozen-lockfile)
  node "$here/scripts/skathi-version.mjs" installed
  (cd "$here/app" && bun run payload)
  node "$here/scripts/skathi-version.mjs" payload
fi
if [ "$what" != payload ]; then
  [ -d "$FFMPEG_DIR/include" ] || { echo "no FFmpeg SDK at $FFMPEG_DIR (scripts/build-macos-libs-v2.sh, or set FFMPEG_DIR to one)" >&2; exit 1; }
  if [ "${FP_SYMBOLS:-}" = 1 ]; then
    export CARGO_PROFILE_RELEASE_DEBUG=line-tables-only CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO=packed
  fi
  (cd "$here" && cargo build --release --locked)
fi
