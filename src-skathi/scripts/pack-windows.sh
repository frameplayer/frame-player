#!/usr/bin/env bash
# `vpk pack` for Windows, as release-v2.yml runs it twice around the signing service (docs/v2-beta-release.md,
# "Signing on Windows"). Git Bash.
#   src-skathi/scripts/pack-windows.sh LAYOUT OUT VERSION capture DIR        copy what vpk would sign into DIR
#   src-skathi/scripts/pack-windows.sh LAYOUT OUT VERSION apply UNSIGNED SIGNED   put SIGNED's copies in
# The two must be the same command but for the sign step: the second refuses a file the first did not hand over
# byte for byte. PACKAGE_ID and CHANNEL from the environment; NOTES, a file of release notes, when it is not empty;
# SIGN_EXCLUDE, vpk's --signExclude (a .NET regex on the full path), when set.
set -euo pipefail
[ $# -ge 5 ] || { sed -n '2,7p' "$0" >&2; exit 2; }
layout=$1 out=$2 version=$3 mode=$4
shift 4
here=$(cd "$(dirname "$0")" && pwd)

# vpk runs the template through cmd.exe, one file at a time ({{file}}, quoted by vpk): Windows paths, and none
# with a space, since the template itself is not quoted.
node=$(node -p process.execPath)
template="$node $(cygpath -w "$here/vpk-sign.mjs") $mode"
for dir in "$@"; do
  mkdir -p "$dir"
  template="$template $(cygpath -w "$(cd "$dir" && pwd)")"
done
[ "$(printf '%s' "$template" | tr -cd ' ' | wc -c)" -eq $((2 + $#)) ] || { echo "a path in the sign template has a space: $template" >&2; exit 1; }

extra=()
[ -s "${NOTES:-}" ] && extra=(--releaseNotes "$NOTES")
[ -n "${SIGN_EXCLUDE:-}" ] && extra+=(--signExclude "$SIGN_EXCLUDE")
# Every argument as written: Git Bash would turn a POSIX-looking one (the regex's `/`) into a Windows path.
export MSYS2_ARG_CONV_EXCL='*'
vpk pack -u "$PACKAGE_ID" -v "$version" -c "$CHANNEL" -r win-x64 -e FramePlayer2.exe \
  --packTitle "Frame Player 2" --packAuthors "Frame Player" --shortcuts Desktop,StartMenuRoot \
  --icon "$(cygpath -w "$here/../icons/icon.ico")" -p "$layout" -o "$out" \
  --signTemplate "$template {{file}}" \
  ${extra[@]+"${extra[@]}"}
