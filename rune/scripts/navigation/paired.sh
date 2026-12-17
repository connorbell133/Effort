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
stage="$("$here/stage.sh" "$engine")"
trap '"$stage/cleanup.sh"' EXIT
echo "stage: $stage"
# shellcheck disable=SC1091
source "$stage/env.sh"
export NAVIGATION_RUNE="$rune" NAVIGATION_AX="$ax"
# Bounded: each half gets five minutes at most.
timeout 300 node "$here/reference.mjs" "$port" 2>&1 | tee "$stage/raw/reference.log"
timeout 300 node "$here/rune-stage.mjs" 2>&1 | tee "$stage/raw/rune.log"
"$stage/cleanup.sh"
trap - EXIT
python3 -I "$here/sanitize.py" "$stage/raw" "${out:-$stage/sanitized}"
echo "evidence: ${out:-$stage/sanitized}"
