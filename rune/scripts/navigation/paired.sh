#!/usr/bin/env bash
# The whole paired navigation proof (EFT-365) as one bounded Mac stage: stage, renderer half, Rune
# half, cleanup, then the upload copy. Run it only while holding mac-live-slot. Every process it
# starts is its own (its Rex server, owner, gateway, Chromium and Rune windows, by PID); nothing
# else on the Mac is read, focused or stopped. The stage directory and its raw evidence are kept.
#
#   scripts/navigation/paired.sh /abs/effort-rune /abs/rex-effort-engine PORT [/abs/ax-controls] [OUT]
set -euo pipefail
here="$(cd -- "$(dirname -- "$0")" && pwd)"
rune="${1:?the debug effort-rune built from this tree}" engine="${2:?the built engine entry point}"
port="${3:?a spare port, never 5199}" ax="${4:-}" out="${5:-}"
[[ "$port" != 5199 ]]
# NAVIGATION_STAGE reuses a stage an earlier NAVIGATION_HALF=reference run left up, so both halves
# read the same fixture; NAVIGATION_HALF=reference runs only the offscreen half (windowless Electron
# bridge, headless Chromium) and leaves the stage running, with no native window opened.
stage="${NAVIGATION_STAGE:-$("$here/stage.sh" "$engine")}"
trap '"$stage/cleanup.sh"' EXIT
echo "stage: $stage"
# shellcheck disable=SC1091
source "$stage/env.sh"
export NAVIGATION_RUNE="$rune" NAVIGATION_AX="$ax"
# Bounded: each half gets five minutes at most.
if ! grep -qs '"event":"done"' "$stage/raw/electron/electron.jsonl"; then
  timeout 300 node "$here/reference.mjs" "$port" 2>&1 | tee "$stage/raw/reference.log"
fi
if [[ "${NAVIGATION_HALF:-}" == reference ]]; then trap - EXIT; echo "staged: $stage"; exit 0; fi
# A foreground Rune window takes the front: the app that had it gets it back.
front="$(lsappinfo info -only bundleid "$(lsappinfo front)" | sed -n 's/.*="\(.*\)"/\1/p')"
timeout "${NAVIGATION_RUNE_LIMIT:-300}" node "$here/rune-stage.mjs" 2>&1 | tee "$stage/raw/rune.log"
# NAVIGATION_ACTIVATE: a helper that activates a running app by bundle ID (NSRunningApplication).
if [[ "${NAVIGATION_FOREGROUND:-}" == 1 && -n "$front" && -n "${NAVIGATION_ACTIVATE:-}" ]]; then "$NAVIGATION_ACTIVATE" "$front" || echo "front not restored"; fi
echo "front: $front"
"$stage/cleanup.sh"
trap - EXIT
python3 -I "$here/sanitize.py" "$stage/raw" "${out:-$stage/sanitized}"
echo "evidence: ${out:-$stage/sanitized}"
