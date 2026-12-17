#!/usr/bin/env bash
# Live dictation proof on a Mac (EFT-375): Rune's mic against the Electron reference, both on one
# disposable stage, with synthetic speech. Run with the shared Mac slot held:
#
#   DICTATE_BUNDLES=<a private folder> bash rune/scripts/dictate/run.sh RUNE_BINARY FRESH_EFFORT_APP
#
# RUNE_BINARY is this checkout's release build; FRESH_EFFORT_APP a freshly packaged Effort.app that
# has out/main/dictate-helper.js (`electron-builder --mac dir`), never the installed daily app.
#
# Without DICTATE_LIVE=yes it only stages and checks, then cleans up: a private Rex server and
# owner with one worker (../notify/stage.sh), a copy of the fresh Effort.app (the helper's host and
# the Electron reference), and a throwaway Rune bundle with a run-only name and bundle ID, the
# desktop's NSMicrophoneUsageDescription and, for this test copy only, the audio-input entitlement
# its hardened-runtime ad hoc signature needs. It records each binary's SHA-256, the checkout path
# compiled into Rune, the signatures, and that the staged helper answers on the existing speech
# model (linked read-only into the stage, never downloaded). Nothing opens the microphone.
#
# With DICTATE_LIVE=yes (only once a person is at the Mac to answer the prompt) it runs dictate.mjs:
# the Electron reference first, headless, with Chromium's fake microphone playing the synthetic
# speech (no prompt), then Rune through LaunchServices. Pressing Rune's mic makes macOS ask once
# for the microphone for this run's bundle; nothing here answers it. Evidence stays in the stage.
#
# On exit it stops the stage and the reference, unregisters and deletes the bundles it made (by
# their exact path), and names the Microphone privacy entry a grant leaves; it never edits it.
set -euo pipefail
here="$(cd -- "$(dirname -- "$0")" && pwd)"
root="$(cd -- "$here/../../.." && pwd)"
binary="${1:?Pass the Rune release binary}"
ref="${2:?Pass a freshly built Effort.app with the dictation helper}"
engine="${DICTATE_ENGINE:-$root/engine/node/dist/bin/rex-effort-engine}"
base="${DICTATE_BUNDLES:?Set DICTATE_BUNDLES to a private folder for the disposable bundles}"
model="$HOME/.local/state/rex-effort/models/whisper-small.en-Q8_0.gguf"
usage="Effort uses the microphone when you dictate a message."
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
fail() { echo "FAIL: $*" >&2; exit 1; }
[[ -x "$binary" && -f "$engine" && -d "$base" ]] || fail "missing $binary, $engine or $base"
[[ -f "$ref/Contents/Resources/app/out/main/dictate-helper.js" ]] || fail "$ref has no dictation helper"
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$ref/Contents/Info.plist")" == com.connorbell133.effort ]] || fail "$ref is not the desktop's identity"
[[ "$(cd "$ref/../.." && pwd)" != /Applications && "$ref" != "$HOME/Applications/"* ]] || fail "use a fresh build, not an installed app"
[[ -f "$model" && $(stat -f %z "$model") == 269674144 ]] || fail "the existing speech model is not at $model"
# The binary must be this checkout's: Cargo compiles the package's own path into it.
grep -qF "$root/rune" <(strings - "$binary") || fail "$binary was not built from $root"

export OPERATOR_RUNNING_SECS=86400 # Worker A never asks: the composer is all this needs
stage="$(bash "$root/rune/scripts/notify/stage.sh" "$engine")"
ev="$stage/evidence"
# DICTATE_RUN reuses an earlier run's bundle ID: the same build signs to the same ad hoc
# identity, so the permission that run was given still applies and macOS does not ask again.
run="${DICTATE_RUN:-$(basename "$stage" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')}"
[[ "$run" =~ ^[a-z0-9]{6}$ ]] || fail "DICTATE_RUN is six lowercase letters or digits"
bundle_id="com.connorbell133.effort.rune-preview.dictate.$run"
app_name="Effort Rune Dictate $run"
bundles="$(mktemp -d "$base/eft375-proof.XXXXXX")"
app="$bundles/$app_name.app"
ref_pid=
on_exit() {
  [[ -n "$ref_pid" ]] && kill "$ref_pid" 2>/dev/null || true
  bash "$stage/cleanup.sh" >/dev/null 2>&1 || true
  # Anything still running from this run's own bundles (its unique folder), e.g. after a signal.
  if [[ "$bundles" == "$base"/eft375-proof.?????? ]]; then pkill -f "$bundles/" 2>/dev/null || true; sleep 1; fi
  # This run's own bundle ID only, while it is still registered; no other app's permission.
  if [[ -f "$ev/prompted" && "$bundle_id" == com.connorbell133.effort.rune-preview.dictate.?????? ]]; then
    "$lsregister" -f "$app" 2>/dev/null || true # tccutil finds a bundle ID only through LaunchServices
    if tccutil reset Microphone "$bundle_id" >>"$ev/leftovers" 2>&1; then touch "$ev/reset"; fi
  fi
  if [[ -d "$app" ]]; then "$lsregister" -u "$app" 2>/dev/null || true; echo "unregistered: $app"; fi
  if [[ "$bundles" == "$base"/eft375-proof.?????? && -d "$bundles" ]]; then rm -rf -- "$bundles"; echo "removed: $bundles"; fi
  if [[ -f "$ev/reset" ]]; then
    echo "Microphone entry for $bundle_id ($app_name) reset by its exact ID" | tee -a "$ev/leftovers"
  elif [[ -f "$ev/prompted" ]]; then
    echo "LEFT: the Microphone entry for $bundle_id ($app_name); tccutil could not reset it (see leftovers); remove it in System Settings" | tee -a "$ev/leftovers"
  else
    echo "no microphone prompt was shown for $bundle_id" | tee -a "$ev/leftovers"
  fi
  echo "stage cleaned: $stage (evidence kept in $ev)"
}
trap on_exit EXIT

# The fresh Effort.app: the helper's host (EFFORT_RUNE_APPS) and, windowless, the Electron reference.
mkdir -p "$bundles/apps"
ditto "$ref" "$bundles/apps/Effort.app"
# The throwaway Rune bundle.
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
  <key>NSMicrophoneUsageDescription</key><string>$usage</string>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist" >/dev/null
cat > "$bundles/test.entitlements" <<'ENT'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.device.audio-input</key><true/></dict></plist>
ENT
# Ad hoc and local: a test copy, never published, signed as the preview is plus the entitlement.
codesign --force --options runtime --entitlements "$bundles/test.entitlements" --sign - "$app"
codesign --verify --strict "$app"
# shellcheck disable=SC1091
source "$stage/env.sh"
mkdir -p "$REX_EFFORT_STATE/models"
ln -s "$model" "$REX_EFFORT_STATE/models/whisper-small.en-Q8_0.gguf"
{
  echo "checkout $(git -C "$root" rev-parse HEAD) $(git -C "$root" status --porcelain | wc -l | tr -d ' ') uncommitted"
  shasum -a 256 "$binary" "$app/Contents/MacOS/effort-rune" "$ref/Contents/Resources/app/out/main/dictate-helper.js" \
    "$bundles/apps/Effort.app/Contents/Resources/app/out/main/dictate-helper.js"
  # Signing rewrites the embedded signature: the code itself must match byte for byte without it.
  cp "$binary" "$bundles/a" && cp "$app/Contents/MacOS/effort-rune" "$bundles/b"
  codesign --remove-signature "$bundles/a" "$bundles/b"
  # Removing it leaves only __LINKEDIT's vmsize apart: every load command else, and every byte after them, match.
  diff <(otool -l "$bundles/a" | sed 1d | grep -v vmsize) <(otool -l "$bundles/b" | sed 1d | grep -v vmsize) >/dev/null ||
    fail "the bundled Rune's load commands differ from the built binary's"
  cmp -s -i $((32 + $(otool -h "$bundles/a" | tail -1 | awk '{print $7}'))) "$bundles/a" "$bundles/b" ||
    fail "the bundled Rune is not the built binary"
  echo "bundled code identical to the build (beyond the signature and __LINKEDIT's size)"
  rm -f "$bundles/a" "$bundles/b"
  echo "compiled-in path: $(strings - "$binary" | grep -oE "$root/rune" | sort -u)"
  echo "bundle: $bundle_id at $app"
  echo "usage: $(plutil -extract NSMicrophoneUsageDescription raw -o - "$app/Contents/Info.plist")"
  codesign -dv "$app" 2>&1 | grep -E "Identifier|flags|CDHash"
  codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert json -o - - 2>/dev/null || true
  echo
  echo "reference: $(plutil -extract CFBundleShortVersionString raw -o - "$ref/Contents/Info.plist") $(plutil -extract NSMicrophoneUsageDescription raw -o - "$ref/Contents/Info.plist")"
} | tee "$ev/integrity.txt"
# The staged helper on the stage's state (the existing model, read-only): no audio, no microphone.
printf '{"id":1,"op":"hello"}\n{"id":2,"op":"state","model":"whisper"}\n' |
  ELECTRON_RUN_AS_NODE=1 "$bundles/apps/Effort.app/Contents/MacOS/Effort" \
    "$bundles/apps/Effort.app/Contents/Resources/app/out/main/dictate-helper.js" 2>/dev/null |
  grep '^@effort-dictate' | tee "$ev/helper-check.txt"
grep -q '"protocol":1' "$ev/helper-check.txt" && grep -q '"state":"ready"' "$ev/helper-check.txt" || fail "the staged helper is not ready"
say -o "$bundles/speech.wav" --file-format=WAVE --data-format=LEI16@16000 "Fix the login redirect in Atlas, then open a pull request."
if [[ "${DICTATE_LIVE:-}" != yes ]]; then
  echo "READY: staged and checked; nothing launched and no microphone opened. DICTATE_LIVE=yes runs the proof."
  exit 0
fi
export DICTATE_APP="$app" DICTATE_BUNDLE_ID="$bundle_id" DICTATE_APP_NAME="$app_name" DICTATE_BUNDLES_DIR="$bundles"
node "$here/dictate.mjs" 2>&1 | tee "$ev/dictate.log"
