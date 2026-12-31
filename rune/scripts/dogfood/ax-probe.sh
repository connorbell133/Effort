#!/usr/bin/env bash
# Asks macOS, not Rune's inspector, for the packaged preview's window: launches it through LaunchServices on the
# stage's engine, finds its Settings button by accessibility identifier, presses it, and opens About the same way.
#   source "$stage/env.sh"; ax-probe.sh "/abs/Effort Rune Preview.app" OUT_DIR
# Exit 0: pressed and opened. 2: not allowed here. 3: macOS refused this shell accessibility access. 4: no window or
# no control; the last tree it read is printed as roles and identifiers, never names or values. 1: other.
# It takes the front, so outside GitHub Actions it needs DOGFOOD_ALLOW_LOCAL=1.
# It has not passed on any Mac yet. Its first hosted run read a window but found no Settings button, and did not say
# what it saw instead.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true || ${DOGFOOD_ALLOW_LOCAL:-} == 1 ]] ||
  { echo "ax-probe.sh opens a window on this Mac. Set DOGFOOD_ALLOW_LOCAL=1 to run it here." >&2; exit 2; }
app="$(cd -- "${1:?packaged preview}" && pwd -P)" out="${2:?output folder}"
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

# Prints the window's size, then every element's depth, role and identifier, one a line. With a second argument it
# presses that control. It walks the tree itself: `entire contents` gives no reason for what it leaves out. An element
# that cannot be read is a line of its own with the error's number.
tree() {
  /usr/bin/osascript - "$pid" "${1:-}" <<'APPLESCRIPT'
property wanted : ""
property found : {}
property pressed : false

on walk(e, depth)
  tell application "System Events"
    set i to "-"
    try
      set r to (get role of e) as text
      try
        set v to value of attribute "AXIdentifier" of e
        if v is not missing value and v is not "" then set i to v as text
      end try
      set end of found to (depth as text) & " " & r & " " & i
      if wanted is not "" and i is wanted and not pressed then
        set pressed to true
        perform action "AXPress" of e
        return
      end if
      set kids to (get UI elements of e)
    on error number n
      set end of found to (depth as text) & " error " & n
      return
    end try
  end tell
  if depth < 40 and (count of found) < 3000 then
    repeat with k in kids
      my walk(contents of k, depth + 1)
      if pressed then return
    end repeat
  end if
end walk

on run argv
  set wanted to item 2 of argv
  set found to {}
  set pressed to false
  tell application "System Events"
    set p to first process whose unix id is ((item 1 of argv) as integer)
    set frontmost of p to true
    set n to count of windows of p
    if n is 0 then return "windows 0"
    set w to window 1 of p
    set {x, y} to size of w
    set end of found to "windows " & n & " size " & x & " " & y
  end tell
  walk(w, 0)
  set AppleScript's text item delimiters to linefeed
  return found as text
end run
APPLESCRIPT
}
has() { awk -v id="$1" 'NF == 3 && $3 == id { found = 1 } END { exit !found }' "$2"; }
# The tree is exported once something reads it, so the first reads may be nearly empty.
wait_id() {
  for _ in {1..20}; do
    if tree > "$out/$2" 2> "$out/ax-error.txt"; then has "$1" "$out/$2" && return 0; fi
    if grep -qE -- '-(1719|25211|1743)' "$out/ax-error.txt" && grep -qiE 'not allowed|not authori' "$out/ax-error.txt"; then
      cat "$out/ax-error.txt" >&2; exit 3
    fi
    sleep 1
  done
  return 1
}
missing() { # what, file
  {
    echo "AX: $1. The last tree macOS gave, as depth, role and identifier:"
    head -n 200 "$out/$2"
    [[ $(wc -l < "$out/$2") -le 200 ]] || echo "... $(wc -l < "$out/$2" | tr -d ' ') lines in all"
    cat "$out/ax-error.txt"
  } >&2
  exit 4
}
# The preview's window alone: never the screen, which may show something else.
picture() {
  local window
  window=$(/usr/bin/osascript -l JavaScript - "$pid" <<'JXA'
ObjC.import("CoreGraphics");
function run([pid]) {
  // On screen, without those of the desktop; 0 is relative to no window.
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
  const own = all.find(w => w.kCGWindowOwnerPID === Number(pid) && w.kCGWindowLayer === 0);
  return own ? String(own.kCGWindowNumber) : "";
}
JXA
  ) || window=''
  if [[ ! $window =~ ^[0-9]+$ ]] || ! screencapture -x -o -l "$window" "$out/$1"; then echo "AX: no picture of the window" >&2; fi
}
wait_id settings ax-before.txt || { picture ax-before.png; missing "no Settings button in the window" ax-before.txt; }
picture ax-before.png
tree settings > /dev/null
wait_id settings-section-about ax-settings.txt || missing "Settings did not open" ax-settings.txt
tree settings-section-about > /dev/null
wait_id about-preview-commit ax-after.txt || missing "About did not open" ax-after.txt
picture ax-after.png
echo "PASS accessibility: macOS found $(awk 'NF == 3 && $2 != "error" && $3 != "-"' "$out/ax-before.txt" | wc -l | tr -d ' ') identified controls and opened Settings, About"
