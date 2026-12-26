#!/usr/bin/env bash
# CI only (rust-v2.yml), after the first cargo command and before the next: makes the folder redjs
# (Skathi's JS engine) downloads into worth keeping between runs. REDJS_CACHE_DIR names it.
#
#   - Its files get an old date. Cargo reruns a build script when a file it names is missing or newer
#     than the script's start, and the run that downloads writes them after it: without this the next
#     run compiles redjs and everything above it again.
#   - The engines of other versions of redjs, restored from an older cache, are deleted: 1.3 GB each.
set -euo pipefail
cd "$(dirname "$0")/.."

dir="${REDJS_CACHE_DIR:?}" cargo="${CARGO_HOME:-$HOME/.cargo}"
if command -v cygpath > /dev/null; then dir="$(cygpath -u "$dir")"; cargo="$(cygpath -u "$cargo")"; fi
if [ ! -d "$dir" ]; then
  echo "::warning::redjs left nothing in $dir: its engine is downloaded and it is compiled in every run"
  exit 0
fi
find "$dir" -type f -exec touch -t 200001010000 {} +

version="$(awk '/^name = "redjs"/ { getline; gsub(/[^0-9.]/, ""); print; exit }' Cargo.lock)"
engine="$(cat "$cargo"/registry/src/*/redjs-"$version"/pins.txt | awk '$1 == "webkit.version" { print substr($3, 1, 12) }')"
if ! ls -d "$dir/webkit-$engine-"* > /dev/null; then
  echo "::warning::no engine $engine of redjs $version in $dir: nothing was deleted"
  exit 0
fi
find "$dir" -mindepth 1 -maxdepth 1 -name 'webkit-*' ! -name "webkit-$engine-*" -print -exec rm -rf {} +
