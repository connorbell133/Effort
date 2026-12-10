#!/usr/bin/env bash
# Run from mac-app. Inspect and exercise the app on the read-only image.
set -euo pipefail
version=$(node -p "require('./package.json').version")
dmg="dist/Effort-$version-arm64.dmg"
case "${1:-}" in ''|--local) ;; *) exit 2 ;; esac
developer_id='=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
if [[ ${1:-} != --local ]]; then
  codesign --verify --strict -R "$developer_id" "$dmg"
  xcrun stapler validate "$dmg"
fi
temp=$(mktemp -d)
mount="$temp/volume"
mkdir "$mount"
attached=false
cleanup() {
  if [[ $attached == true ]]; then hdiutil detach "$mount" || return 1; fi
  rm -rf "$temp"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$dmg"
attached=true
app="$mount/Effort.app"
res="$app/Contents/Resources"
exe="$app/Contents/MacOS/Effort"
test "$(readlink "$mount/Applications")" = /Applications
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
test "$(lipo -archs "$exe")" = arm64
codesign --verify --deep --strict "$app"
if [[ ${1:-} != --local ]]; then
  codesign --verify --strict -R "$developer_id" "$app"
  codesign -dv --verbose=4 "$app" 2>&1 | grep -E 'flags=.*[(,]runtime[,)]'
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=2 "$app"
fi
find "$app" -type f -exec file -N {} + > "$temp/files"
sed -n 's/: Mach-O .*//p' "$temp/files" > "$temp/machos"
test -s "$temp/machos"
while IFS= read -r binary; do
  lipo -verify_arch arm64 "$binary"
  if [[ ${1:-} != --local ]]; then codesign --verify --strict -R "$developer_id" "$binary"; fi
done < "$temp/machos"
for resource in starter/prompts/backend.md rex_effort/{link,snap,watch}.lua skills/rex-effort/SKILL.md \
  .claude-plugin/{plugin,marketplace}.json hooks/hooks.json app/out/{main/index.js,preload/index.cjs,renderer/index.html,renderer/artifact-preview.html}; do
  test -s "$res/$resource" || { echo "Missing $resource" >&2; exit 1; }
done
(
  cd "$res/app"
  export HOME="$temp" REX_EFFORT_HOME="$temp/config" REX_EFFORT_STATE="$temp/state" ELECTRON_RUN_AS_NODE=1
  "$exe" "$res/bin/rex-effort" settings --global --json > "$temp/settings.json"
  jq -e 'length > 0' "$temp/settings.json" >/dev/null
  "$exe" "$res/bin/rex-effort-read" --help
  "$exe" --input-type=module -e 'await import("undici"); const t = await import("transcribe-cpp"); console.log("Native dictation library", t.version());'
)
checksum=$(shasum -a 256 "$dmg")
echo "$checksum"
if [[ -n ${GITHUB_OUTPUT:-} ]]; then echo "dmg_sha256=${checksum%% *}" >> "$GITHUB_OUTPUT"; fi
