#!/usr/bin/env bash
# Wraps a checked Rune release binary as a throwaway test copy of the preview: package.sh's Info.plist and
# hardened-runtime ad hoc signature, with a test name and bundle ID so it shares no macOS state with an
# installed preview. Refuses a binary whose SHA-256 or compiled-in checkout path is not the expected one.
#
#   scripts/dogfood/bundle.sh BINARY SHA256 SOURCE_CHECKOUT OUT_DIR
# Install the source checkout's desktop dependencies and build its client SDK first,
# as for scripts/preview/package.sh.
set -euo pipefail
binary="${1:?Rune release binary}" want="${2:?its SHA-256}" source="${3:?checkout it was built from}" dir="${4:?output folder}"
fail() { echo "FAIL: $*" >&2; exit 1; }
[[ "$(shasum -a 256 "$binary" | cut -d' ' -f1)" == "$want" ]] || fail "$binary is not $want"
[[ "$(strings - "$binary" | grep -oE '/Users/[^ ]*/Effort/rune' | grep -v '/.cargo/' | sort -u)" == "$source/rune" ]] || fail "$binary was not built from $source"
name="Effort Rune EFT368"
app="$dir/$name.app"
[[ ! -e "$app" ]] || fail "$app exists"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$binary" "$app/Contents/MacOS/effort-rune"
cp "$source/LICENSE" "$source/rune/relay/host-relay.mjs" "$source/rune/relay/peer-project.mjs" "$app/Contents/Resources/"
# Match the installed preview's helper discovery, including both Ghostty WASM files.
# The same checkout that produced the binary must provide its helpers.
node "$source/rune/scripts/terminal/bundle.mjs" "$app/Contents/Resources/terminal"
for resource in bridge.mjs ghostty-vt.wasm ghostty-callbacks.wasm; do
  [[ -s "$app/Contents/Resources/terminal/$resource" ]] || fail "missing terminal resource $resource"
done
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.connorbell133.effort.rune-preview.eft368</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>effort-rune</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>0.1.3</string>
  <key>CFBundleVersion</key><string>0.1.3</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Effort uses the microphone when you dictate a message.</string>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist" >/dev/null
codesign --force --options runtime --sign - "$app"
codesign --verify --strict "$app"
# Signing rewrites the embedded signature: the code must match the build byte for byte without it.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp "$binary" "$tmp/a"; cp "$app/Contents/MacOS/effort-rune" "$tmp/b"
codesign --remove-signature "$tmp/a" "$tmp/b"
diff <(otool -l "$tmp/a" | sed 1d | grep -v vmsize) <(otool -l "$tmp/b" | sed 1d | grep -v vmsize) >/dev/null || fail "load commands differ"
cmp -s -i $((32 + $(otool -h "$tmp/a" | tail -1 | awk '{print $7}'))) "$tmp/a" "$tmp/b" || fail "the bundled code is not the build"
echo "binary $want (built from $source)"
echo "bundled $(shasum -a 256 "$app/Contents/MacOS/effort-rune" | cut -d' ' -f1) at $app"
echo "relay $(shasum -a 256 "$app/Contents/Resources/host-relay.mjs" | cut -d' ' -f1)"
shasum -a 256 "$app/Contents/Resources/terminal/"{bridge.mjs,ghostty-vt.wasm,ghostty-callbacks.wasm}
codesign -dv "$app" 2>&1 | grep -E "^Identifier|flags|CDHash="
