#!/usr/bin/env bash
# Builds the opt-in Apple Silicon preview: dist/Effort Rune Preview.app and its DMG.
# The private desktop helpers are bundled from the checkout: install apps/desktop and run its build:client and build:gateway first.
# Signs ad hoc unless CODESIGN_IDENTITY is set. It also notarizes when APPLE_API_KEY (a .p8 path),
# APPLE_API_KEY_ID and APPLE_API_ISSUER are set, the names the Electron release signs with.
set -euo pipefail
# A command that fails on its own says which one it was, even when it printed nothing.
trap 'status=$?; echo "FAIL: line $LINENO exited $status: $BASH_COMMAND" >&2' ERR
cd "$(dirname "$0")/../.."
source scripts/preview/disk-image.sh
source scripts/preview/revision.sh
[[ $(uname -m) == arm64 ]] || { echo "Build the preview on an Apple Silicon Mac." >&2; exit 1; }

version=$(plutil -extract version raw -o - ../apps/desktop/package.json)
# Which source this is: the version alone is the same for every commit. "-dirty" marks uncommitted changes, and new
# files where the package takes its files from. The binary (Settings, About), Info.plist (EffortSourceRevision) and
# the DMG's name all carry it.
revision=$(source_revision .. LICENSE rune tests/fixtures/rune engine/protocol apps/desktop/src \
  packages/{client-ts,gateway,ui}/{src,package.json,index.ts,node.ts,public})
EFFORT_SOURCE_REVISION="$revision" MACOSX_DEPLOYMENT_TARGET=13.0 cargo build --locked --release

name="Effort Rune Preview"
app="dist/$name.app"
short=${revision:0:12}
[[ $revision != *-dirty ]] || short+=-dirty
dmg="dist/Effort-Rune-Preview-$version-$short-arm64.dmg"
rm -rf dist
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/release/effort-rune "$app/Contents/MacOS/effort-rune"
cp ../LICENSE relay/host-relay.mjs relay/peer-project.mjs "$app/Contents/Resources/"
# The live terminal's helper, which the installed Effort app's runtime runs as it runs host-relay.mjs.
node scripts/terminal/bundle.mjs "$app/Contents/Resources/terminal"
node scripts/worker-actions/bundle.mjs "$app/Contents/Resources/worker-actions"
sips -s format icns ../packages/ui/public/icon-512.png --out "$app/Contents/Resources/icon.icns" >/dev/null
# The identifier is what keeps this app's macOS preferences and window state apart from Electron's.
# The microphone text is the desktop's (electron-builder.yml); the audio-input entitlement the hardened runtime also
# needs is the release owner's to add, so until then dictation takes its permission-denied path.
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.connorbell133.effort.rune-preview</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>effort-rune</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>EffortSourceRevision</key><string>$revision</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Effort uses the microphone when you dictate a message.</string>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist" >/dev/null

identity=${CODESIGN_IDENTITY:--}
sign=(codesign --force --options runtime --sign "$identity")
[[ $identity == - ]] || sign+=(--timestamp)
notarize() {
  xcrun notarytool submit "$1" --key "$APPLE_API_KEY" --key-id "${APPLE_API_KEY_ID:?}" \
    --issuer "${APPLE_API_ISSUER:?}" --wait --output-format json | tee /dev/stderr | grep -q '"status": *"Accepted"'
}
"${sign[@]}" "$app"
if [[ $identity != - && -n ${APPLE_API_KEY:-} ]]; then
  ditto -c -k --keepParent "$app" dist/notarize.zip
  notarize dist/notarize.zip
  xcrun stapler staple "$app"
  rm dist/notarize.zip
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/$name.app"
ln -s /Applications "$stage/Applications"
# -ov: a failed try can leave a partial image behind.
disk_image create -ov -volname "$name" -srcfolder "$stage" -format UDZO "$dmg"
if [[ $identity != - ]]; then
  "${sign[@]}" "$dmg"
  if [[ -n ${APPLE_API_KEY:-} ]]; then
    # Two commands, not &&: set -e does not stop on a failure to the left of &&.
    notarize "$dmg"
    xcrun stapler staple "$dmg"
  fi
fi
echo "built from commit $revision"
(cd dist && shasum -a 256 "${dmg#dist/}")
