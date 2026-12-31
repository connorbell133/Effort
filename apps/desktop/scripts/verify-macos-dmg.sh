#!/usr/bin/env bash
# Run from apps/desktop. Inspect and exercise the app on the read-only image.
set -euo pipefail
version=$(node -p "require('./package.json').version")
if [[ ${RELEASE_TAG:-} == *-rc.* ]]; then version=${RELEASE_TAG#v}; fi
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
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" = com.connorbell133.effort
test "$(node -p 'require(process.argv[1]).version' "$res/app/package.json")" = "$version"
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
bash scripts/macos-release.sh verify-architectures < "$temp/machos"
if [[ ${1:-} != --local ]]; then
  while IFS= read -r binary; do
    codesign --verify --strict -R "$developer_id" "$binary"
  done < "$temp/machos"
fi
for resource in engine/node/starter/prompts/backend.md engine/node/rex_effort/{link,snap,watch}.lua skills/rex-effort/SKILL.md \
  engine/node/engine-artifact.json engine/node/node_modules/@opentelemetry/sdk-trace/package.json \
  engine/node/src/node/engineClient.ts engine/node/src/engine/commandMetrics.ts \
  engine/node/src/node/{telemetryIdentity,telemetryTraces}.ts \
  .claude-plugin/{plugin,marketplace}.json hooks/hooks.json app/out/{main/index.js,preload/index.cjs,renderer/index.html,renderer/artifact-preview.html}; do
  test -s "$res/$resource" || { echo "Missing $resource" >&2; exit 1; }
done
# Settings, About in the Rune preview compares this commit, so it has to be the one checked out here.
revision=$(jq -r '.sourceRevision // "none"' "$res/engine/node/engine-artifact.json")
test "${revision%-dirty}" = "$(git rev-parse HEAD)" || { echo "The engine names commit $revision, not $(git rev-parse HEAD)" >&2; exit 1; }
echo "Engine built from commit $revision"
for alias in mac-app/src/{engine,node,shared} starter rex_effort; do
  test -L "$res/$alias" && test -d "$res/$alias" || { echo "Missing compatibility path $alias" >&2; exit 1; }
done
(
  cd "$res/app"
  export HOME="$temp" REX_EFFORT_HOME="$temp/config" REX_EFFORT_STATE="$temp/state" ELECTRON_RUN_AS_NODE=1
  REX_EFFORT_TRACE_FILE="$temp/trace.jsonl" "$exe" "$res/bin/rex-effort" settings --global --json > "$temp/settings.json"
  jq -e 'length > 0' "$temp/settings.json" >/dev/null
  jq -e '.name == "effort.cli.settings" and (.traceId | length == 32)' "$temp/trace.jsonl" >/dev/null
  jq -se --arg release "$version" 'length == 1 and .[0].release == $release and .[0].command == "settings" and .[0].outcome == "succeeded"' \
    "$temp/state/command-outcomes/"*.jsonl >/dev/null
  "$exe" "$res/bin/rex-effort-read" --help
  "$exe" --input-type=module -e 'await import("undici"); const t = await import("transcribe-cpp"); console.log("Native dictation library", t.version());'
)
node scripts/verify-packaged-headless.mjs "$exe" "$res"
node scripts/verify-packaged-traces.mjs "$exe" "$res" "$temp"
ruby -ryaml - "$res/app-update.yml" <<'RUBY'
provider = YAML.safe_load(File.read(ARGV.fetch(0)))
abort "Incorrect public update provider" unless provider.values_at("provider", "owner", "repo", "private") == ["github", "connorbell133", "Effort", false]
RUBY
report_checksums() {
  manifest=$(RELEASE_TAG="v$version" bash scripts/macos-release.sh checksums)
  printf '%s\n' "$manifest"
  if [[ -n ${GITHUB_OUTPUT:-} ]]; then
    checksum=$(printf '%s\n' "$manifest" | shasum -a 256)
    echo "set_sha256=${checksum%% *}" >> "$GITHUB_OUTPUT"
  fi
}
if [[ $version == *-rc.* ]]; then
  report_checksums
  exit 0
fi
zip="dist/Effort-$version-arm64.zip"
ruby -ryaml -rdigest -rbase64 - "$version" "$zip" <<'RUBY'
version, zip = ARGV
feed = YAML.safe_load(File.read("dist/latest-mac.yml"))
sha = Base64.strict_encode64(Digest::SHA512.file(zip).digest)
name = File.basename(zip)
abort "Incorrect update version or ZIP digest" unless feed.values_at("version", "path", "sha512") == [version, name, sha]
abort "Incorrect update files" unless feed.fetch("files").map { |f| f.values_at("url", "sha512", "size") } == [[name, sha, File.size(zip)]]
RUBY
python3 - "$zip" <<'PYTHON'
import base64, gzip, hashlib, json, sys
with gzip.open(sys.argv[1] + ".blockmap") as blockmap, open(sys.argv[1], "rb") as archive:
    data = json.load(blockmap)
    [entry] = data["files"]
    if data["version"] != "2" or entry["offset"] != 0 or len(entry["sizes"]) != len(entry["checksums"]):
        sys.exit("Invalid ZIP block map")
    for size, expected in zip(entry["sizes"], entry["checksums"]):
        chunk = archive.read(size)
        digest = hashlib.blake2b(chunk, digest_size=18).digest()
        if size <= 0 or len(chunk) != size or base64.b64encode(digest).decode() != expected:
            sys.exit("ZIP block checksum mismatch")
    if archive.read(1):
        sys.exit("Incomplete ZIP block map")
PYTHON
ditto -x -k "$zip" "$temp/update"
zip_app="$temp/update/Effort.app"
codesign --verify --deep --strict "$zip_app"
# The code directory seals the executable, Info.plist and resource envelope.
cdhash() { codesign -dv --verbose=4 "$1" 2>&1 | sed -n 's/^CDHash=//p'; }
expected=$(cdhash "$app")
test -n "$expected" && test "$(cdhash "$zip_app")" = "$expected" || exit 1
if [[ ${1:-} != --local ]]; then
  codesign --verify --strict -R "$developer_id" "$zip_app"
  xcrun stapler validate "$zip_app"
  spctl --assess --type execute --verbose=2 "$zip_app"
fi
report_checksums
