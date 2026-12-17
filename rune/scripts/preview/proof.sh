#!/usr/bin/env bash
# Installs the packaged preview from its DMG into a temporary folder, launches it through
# LaunchServices against a controlled engine, quits it and uninstalls it. This opens a window.
# The controlled engine is a fixture: a checkout-built engine laid out as Effort.app, with this
# machine's node as its runtime. It is not the released Electron app. HOME stays the real one, and
# the fixture owner gets its own config, state and a Rex address with no server behind it.
# The fixture folder is left in /private/tmp for inspection; only the launched processes are stopped.
# With --released, the engine is instead the Effort.app inside the published release DMG pinned below,
# run by its own runtime. It is staged in the fixture folder, never in an Applications folder, its
# window is never opened, and the copy is removed afterwards.
# Usage: proof.sh PREVIEW.dmg ENGINE_DIST   (ENGINE_DIST: pnpm --dir engine/node build --engine-only)
#        proof.sh PREVIEW.dmg --released EFFORT.dmg
set -euo pipefail
# A command that fails on its own says which one it was, even when it printed nothing.
trap 'status=$?; echo "FAIL: line $LINENO exited $status: $BASH_COMMAND" >&2' ERR
source "$(dirname "$0")/disk-image.sh"
# https://github.com/connorbell133/Effort/releases/download/v0.1.4-rc.3/Effort-0.1.4-rc.3-arm64.dmg
released_version=0.1.4-rc.3
released_sha256=4183883377230b3702df31ca65b5c43659c33765f8f915c037f319253ea2dc6d

dmg=${1:?preview DMG}
released=''
if [[ ${2:-} == --released ]]; then
  released=${3:?released Effort DMG}
  echo "$released_sha256  $released" | shasum -a 256 -c - >/dev/null || { echo "FAIL: not the pinned Effort $released_version DMG" >&2; exit 1; }
else
  engine=$(cd "${2:?built engine directory}" && pwd)
  repo=$(cd "$(dirname "$0")/../../.." && pwd)
  node=$(command -v node)
fi

# Short, because the owner's Unix socket path has a length limit.
fixture=$(mktemp -d /private/tmp/rune-proof.XXXXXX)
case "$fixture" in /private/tmp/rune-proof.??????) ;; *) echo "unexpected fixture root: $fixture" >&2; exit 1 ;; esac
apps="$fixture/Applications"
app="$apps/Effort Rune Preview.app"
desktop="$apps/Effort.app/Contents"
preview="$app/Contents/MacOS/effort-rune"
fixture_env=(REX_EFFORT_HOME="$fixture/config" REX_EFFORT_STATE="$fixture/state"
  REX_SERVER="unix://$fixture/no-rex.sock" EFFORT_RUNE_APPS="$apps")
owner_env=(env -i HOME="$HOME" PATH=/usr/bin:/bin SHELL=/bin/zsh "${fixture_env[@]}")
preview_pid='' relay_pid='' owner_pid='' mounted=false
# Stops one recorded process: only a single numeric PID that still runs something of the fixture's.
stop() {
  [[ $1 =~ ^[0-9]+$ ]] || return 0
  if ps -o command= -p "$1" | grep -qF "$fixture/"; then kill "$1"; fi
}
cleanup() {
  if [[ $mounted == true ]]; then hdiutil detach -quiet "$fixture/volume" || true; fi
  [[ -n $owner_pid ]] || owner_pid=$(lsof -t "$fixture/state/serve.sock" 2>/dev/null | head -1) || true
  stop "$relay_pid" || true
  stop "$preview_pid" || true
  stop "$owner_pid" || true
  if [[ -n $released ]]; then
    for _ in $(seq 50); do [[ -n $owner_pid ]] && kill -0 "$owner_pid" 2>/dev/null || break; sleep 0.2; done
    # A second app with Effort's bundle identifier is not left lying around.
    rm -rf -- "${fixture:?}/Applications/Effort.app"
  fi
  echo "fixture kept at $fixture"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
await() { for _ in $(seq 150); do "$@" >/dev/null 2>&1 && return; sleep 0.2; done; return 1; }
id=com.connorbell133.effort.rune-preview
echo "environment: macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(sysctl -n hw.model), $(uname -m)"

mkdir -p "$apps" "$fixture/volume"
disk_image attach -readonly -nobrowse -noautoopen -mountpoint "$fixture/volume" "$dmg"
mounted=true
[[ $(readlink "$fixture/volume/Applications") == /Applications ]] || fail "the DMG has no Applications link"
ditto "$fixture/volume/Effort Rune Preview.app" "$app"
disk_image detach "$fixture/volume"
mounted=false
key() { plutil -extract "$1" raw -o - "$app/Contents/Info.plist"; }
[[ $(key CFBundleIdentifier) == "$id" ]] || fail "bundle identifier"
[[ $(lipo -archs "$preview") == arm64 ]] || fail "architecture"
codesign --verify --deep --strict "$app"
echo "PASS package: $id $(key CFBundleShortVersionString), arm64, signature verifies, copied from the DMG"

if [[ -n $released ]]; then
  disk_image attach -readonly -nobrowse -noautoopen -mountpoint "$fixture/volume" "$released"
  mounted=true
  ditto "$fixture/volume/Effort.app" "$apps/Effort.app"
  disk_image detach "$fixture/volume"
  mounted=false
  [[ $(plutil -extract CFBundleShortVersionString raw -o - "$desktop/Info.plist") == "$released_version" ]] || fail "released version"
  codesign --verify --deep --strict "$apps/Effort.app" || fail "the released app's signature does not verify"
  spctl --assess --type execute "$apps/Effort.app" || fail "Gatekeeper rejects the released app"
  echo "PASS engine: released Effort $released_version from the pinned DMG, signature and Gatekeeper assessment pass"
else
  mkdir -p "$desktop/MacOS" "$desktop/Resources/bin" "$desktop/Resources/engine/node"
  ln -s "$node" "$desktop/MacOS/Effort"
  cp "$repo/bin/rex-effort-engine" "$desktop/Resources/bin/"
  cp -R "$engine/." "$desktop/Resources/engine/node/"
  plutil -create xml1 "$desktop/Info.plist"
  plutil -insert CFBundleIdentifier -string com.connorbell133.effort "$desktop/Info.plist"
  echo "engine: fixture (checkout build run by node $("$node" -v))"
fi

# The live terminal's helper runs on the same runtime: it loads Ghostty from its own folder, and refuses any
# target but an exact local worker before it reaches an owner.
helper="$app/Contents/Resources/terminal/bridge.mjs"
printf '%s\n' 'const { ghostty } = await import(process.argv[2]); (await ghostty()).dispose(); console.log("ghostty");' \
  > "$fixture/terminal-probe.mjs"
[[ $(env -i HOME="$HOME" PATH=/usr/bin:/bin ELECTRON_RUN_AS_NODE=1 "$desktop/MacOS/Effort" "$fixture/terminal-probe.mjs" "$helper") == ghostty ]] ||
  fail "the terminal helper cannot load Ghostty on the staged app's runtime"
refusal=$(env -i HOME="$HOME" PATH=/usr/bin:/bin ELECTRON_RUN_AS_NODE=1 "$desktop/MacOS/Effort" "$helper" studio Proof "" block:probe probe) &&
  fail "the terminal helper accepted a remote target"
[[ $refusal == *'exact local effort'* ]] || fail "the terminal helper's refusal: $refusal"
echo "PASS terminal helper: loads Ghostty on the staged app's runtime and refuses a remote target"

ping() {
  (echo '{"id":1,"op":"ping"}'; sleep 2) |
    "${owner_env[@]}" ELECTRON_RUN_AS_NODE=1 "$desktop/MacOS/Effort" "$desktop/Resources/bin/rex-effort-engine" serve --connect-only 2>/dev/null |
    grep -q '"runtime":"typescript"'
}
ping && fail "an owner was already listening before the launch"
open_env=()
for pair in "${fixture_env[@]}" PATH=/usr/bin:/bin SHELL=/bin/zsh; do open_env+=(--env "$pair"); done
env -i HOME="$HOME" PATH=/usr/bin:/bin /usr/bin/open -g -n "${open_env[@]}" "$app"
await pgrep -f "$preview\$" || fail "the preview did not launch"
preview_pid=$(pgrep -f "$preview\$")
[[ $preview_pid =~ ^[0-9]+$ ]] || fail "expected one preview process, got: $preview_pid"
relay="$desktop/MacOS/Effort $desktop/Resources/bin/rex-effort-engine serve --connect"
relay_started() { relay_pid=$(pgrep -P "$preview_pid") && [[ $(ps -o command= -p "$relay_pid") == "$relay" ]]; }
await relay_started || fail "the preview did not start the staged app's engine relay"
await test -S "$fixture/state/serve.sock" || fail "no owner socket"
ping || fail "the owner did not answer"
owner_pid=$(lsof -t "$fixture/state/serve.sock" | sort -u)
[[ $owner_pid =~ ^[0-9]+$ ]] || fail "expected one owner process, got: $owner_pid"
echo "PASS launch: preview $preview_pid started relay $relay_pid from the staged Effort.app; owner $owner_pid answers"

kill "$preview_pid"
gone() { ! kill -0 "$1" 2>/dev/null; }
await gone "$preview_pid" || fail "the preview did not quit"
await gone "$relay_pid" || fail "the relay outlived the preview"
ping || fail "the owner stopped answering after the preview quit"
[[ $(lsof -t "$fixture/state/serve.sock" | sort -u) == "$owner_pid" ]] || fail "the owner was replaced"
echo "PASS quit: preview and relay exited on SIGTERM; owner $owner_pid still answers"

rm -rf -- "${fixture:?}/Applications/Effort Rune Preview.app"
[[ ! -e $app ]] || fail "the preview is still installed"
[[ -f $desktop/Info.plist ]] || fail "uninstall touched Effort.app"
ping || fail "the owner stopped answering after uninstall"
echo "PASS uninstall: the preview is removed; the staged Effort.app and its owner are untouched"
# Reported and left alone: on a Mac that has used a preview, these may be someone's.
id_paths=("Preferences/$id.plist" "Saved Application State/$id.savedState" "Caches/$id" "Application Support/$id")
for data in "${id_paths[@]}"; do
  [[ ! -e "$HOME/Library/$data" ]] || echo "preview data present: ~/Library/$data"
done
