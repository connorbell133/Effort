#!/usr/bin/env bash
# Asks macOS, not Rune's inspector, for the packaged preview's window: launches it through LaunchServices on the
# stage's engine, finds its Settings button by accessibility identifier, presses it, and opens About the same way.
#   source "$stage/env.sh"; ax-probe.sh "/abs/Effort Rune Preview.app" OUT_DIR
# Exit 0: pressed and opened. 3: macOS refused this shell accessibility access. 4: no window or no button. 1: other.
# NOT YET RUN on any Mac. GitHub's image recipe grants bash and osascript this access; this is the check that it holds.
set -euo pipefail
app="${1:?packaged preview}" out="${2:?output folder}"
binary="$app/Contents/MacOS/effort-rune"
mkdir -p "$out"
pid=''
cleanup() { if [[ $pid =~ ^[0-9]+$ ]] && ps -o command= -p "$pid" | grep -qF "$binary"; then kill "$pid"; fi; }
trap cleanup EXIT

open_env=()
for name in REX_EFFORT_HOME REX_EFFORT_STATE REX_SERVER REX_EFFORT_ENGINE_EXECUTABLE DOGFOOD_RUNTIME DOGFOOD_ENGINE PATH; do
  open_env+=(--env "$name=${!name:?source the stage env.sh first}")
done
/usr/bin/open -n "${open_env[@]}" --env "EFFORT_RUNE_STATE=$DOGFOOD_STAGE/ax-state" --env "EFFORT_RUNE_APPS=$DOGFOOD_STAGE/apps" "$app"
for _ in {1..100}; do pid=$(pgrep -f "^$binary\$" || true); [[ -n $pid ]] && break; sleep 0.2; done
[[ $pid =~ ^[0-9]+$ ]] || { echo "AX: expected one preview process, got: $pid" >&2; exit 4; }

# Prints every accessibility identifier in the window, one a line. With a second argument it presses that control.
ids() {
  /usr/bin/osascript - "$pid" "${1:-}" <<'APPLESCRIPT'
on run argv
  set wanted to item 2 of argv
  set found to {}
  tell application "System Events"
    set p to first process whose unix id is ((item 1 of argv) as integer)
    set frontmost of p to true
    repeat with e in (entire contents of window 1 of p)
      try
        set i to value of attribute "AXIdentifier" of e
        if i is not missing value and i is not "" then
          set end of found to i
          if i is wanted then perform action "AXPress" of e
        end if
      end try
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return found as text
end run
APPLESCRIPT
}
# The tree is exported once something reads it, so the first reads may be empty.
wait_id() {
  for _ in {1..15}; do
    if ids > "$out/$2" 2> "$out/ax-error.txt"; then grep -qx "$1" "$out/$2" && return 0; fi
    if grep -qE -- '-(1719|25211|1743)' "$out/ax-error.txt" && grep -qiE 'not allowed|not authori' "$out/ax-error.txt"; then
      cat "$out/ax-error.txt" >&2; exit 3
    fi
    sleep 1
  done
  return 1
}
wait_id settings ax-before.txt || { echo "AX: no Settings button in the window" >&2; cat "$out/ax-error.txt" >&2; exit 4; }
screencapture -x "$out/ax-before.png" || echo "AX: no screen capture" >&2
ids settings > /dev/null
wait_id settings-section-about ax-settings.txt || { echo "AX: Settings did not open" >&2; exit 4; }
ids settings-section-about > /dev/null
wait_id about-preview-commit ax-after.txt || { echo "AX: About did not open" >&2; exit 4; }
screencapture -x "$out/ax-after.png" || true
echo "PASS accessibility: macOS found $(wc -l < "$out/ax-before.txt" | tr -d ' ') identified controls and opened Settings, About"
