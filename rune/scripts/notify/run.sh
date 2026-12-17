#!/usr/bin/env bash
# Live notification proof on a Mac: does a question reach macOS as a notification, and does its
# banner open that exact worker? Run only while holding the shared Mac slot, with a person at the
# Mac who has agreed to answer one permission prompt:
#
#   bash rune/scripts/notify/run.sh [path/to/effort-rune]     # default: this checkout's debug build
#
# It makes a fresh stage (stage.sh: a private Rex server and owner, one worker), wraps the binary in
# a throwaway .app with a name and bundle ID used by this run only, in a folder of its own under
# ~/Library/Caches, and launches it with `open -n`, which registers it with LaunchServices. macOS
# refuses notification permission, with no prompt, to an app it cannot find and validate there:
# an app under /tmp, or one started by running its executable directly, never gets a prompt.
#
# Nothing here clicks. When macOS shows the permission prompt, the run says so (and, with
# NOTIFY_TELL set to a command, runs it with the message). On Allow, the worker's first question
# is answered in its terminal, it asks a second, and a person clicks that banner. The run passes
# when the click opens exactly that host, effort and worker. It waits WAIT_MINUTES (default 5).
# With NOTIFY_FIRST_ONLY=1 nothing is answered: the person clicks the first question's banner.
#
# On exit it unregisters the app, deletes only the Caches folder it made (by its exact path) and
# stops the stage. A granted permission leaves an entry in Notification settings that only a person
# can remove; the run names it and never edits the preferences. Evidence stays in the stage's
# evidence folder: macOS's own log lines for the bundle, Rune's stderr, the result and receipts.
set -euo pipefail
here="$(cd -- "$(dirname -- "$0")" && pwd)"
root="$(cd -- "$here/../../.." && pwd)"
binary="${1:-${CARGO_TARGET_DIR:-$root/rune/target}/debug/effort-rune}"
engine="${NOTIFY_ENGINE:-$root/engine/node/dist/bin/rex-effort-engine}"
[[ -x "$binary" && -f "$engine" ]] || { echo "Build the Rune binary and the engine first ($binary, $engine)." >&2; exit 2; }
export OPERATOR_ANSWERS=2 OPERATOR_ANSWER_SECS="${OPERATOR_ANSWER_SECS:-5}" OPERATOR_RUNNING_SECS="${OPERATOR_RUNNING_SECS:-15}"
created=
stage="$(bash "$here/stage.sh" "$engine")"
run="$(basename "$stage" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
bundle_id="com.connorbell133.effort.rune-preview.notify.$run"
app_name="Effort Rune Notify $run"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
caches="$(mktemp -d "$HOME/Library/Caches/effort-notify.XXXXXX")"
created="$caches"
app="$caches/$app_name.app"
on_exit() {
  bash "$stage/cleanup.sh" >/dev/null 2>&1 || true
  if [[ -d "$app" ]]; then "$lsregister" -u "$app" 2>/dev/null || true; echo "unregistered: $app"; fi
  if [[ -n "$created" && "$caches" == "$created" && "$created" == "$HOME/Library/Caches/effort-notify."?????? && -d "$created" ]]; then
    rm -rf -- "$created"; echo "removed: $created"
  fi
  if defaults export com.apple.ncprefs - 2>/dev/null | grep -qF "$bundle_id"; then
    echo "Notification settings entry left: $bundle_id ($app_name); remove it by hand" | tee -a "$stage/evidence/leftovers"
  else
    echo "no Notification settings entry for $bundle_id" | tee -a "$stage/evidence/leftovers"
  fi
  echo "stage cleaned: $stage (evidence kept in $stage/evidence)"
}
trap on_exit EXIT
printf '%s\n' "$caches" > "$stage/evidence/caches-path"
mkdir -p "$app/Contents/MacOS"
cp "$binary" "$app/Contents/MacOS/effort-rune"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$bundle_id</string>
  <key>CFBundleName</key><string>$app_name</string>
  <key>CFBundleExecutable</key><string>effort-rune</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>0.0.0</string>
  <key>CFBundleVersion</key><string>0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist" >/dev/null
# Ad hoc, locally: a test copy, never published.
codesign --force --sign - "$app"
{ git -C "$root" rev-parse HEAD; shasum -a 256 "$binary" "$app/Contents/MacOS/effort-rune"; } | tee "$stage/evidence/SHA256"
# `rex-effort ask` must run as the caller, not inside the stage, whose env.sh points Rex and Effort
# at the stage's own server and owner.
if [[ -n "${NOTIFY_TELL:-}" ]]; then
  {
    printf '#!/usr/bin/env bash\n'
    for key in PATH REX_SERVER REX_BLOCK REX_SESSION REX_EFFORT_HOME REX_EFFORT_STATE; do
      if [[ -n "${!key:-}" ]]; then printf 'export %s=%q\n' "$key" "${!key}"; else printf 'unset %s\n' "$key"; fi
    done
    printf 'exec %s "$1"\n' "$NOTIFY_TELL"
  } > "$stage/tell"
  chmod 700 "$stage/tell"
  export NOTIFY_TELL_SCRIPT="$stage/tell"
fi
# shellcheck disable=SC1091
source "$stage/env.sh"
APP_NAME="$app_name" RUNE_BUNDLE_ID="$bundle_id" RUNE_APP="$app" node "$here/notify.mjs" 2>&1 | tee "$stage/evidence/notify.log"
