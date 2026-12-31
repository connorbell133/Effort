#!/usr/bin/env bash
# The EFT-368 rehearsal on a hosted Mac: the packaged preview, a packaged Effort.app and a browser on one private
# engine, with a scripted Rex (scripted-rex.mjs) because the real one cannot be installed there.
#   hosted.sh PREVIEW.dmg /abs/Effort.app EVIDENCE_DIR [RELEASED_EFFORT.dmg]
# Effort.app is packaged from the preview's own checkout and runs the engine. With RELEASED_EFFORT.dmg, that older
# app's window is used before and after the preview, on the newer engine: the rollback someone would really make.
# It runs stage.sh and pair.mjs as the Mac rehearsal does, without their Terminal leg, then checks the receipts.
# It proves nothing about Rex: Terminal, Open in Rex and harness hooks stay with the rehearsal on a Mac that has it.
# It opens windows and takes the front, so outside GitHub Actions it needs DOGFOOD_ALLOW_LOCAL=1.
# EVIDENCE_DIR has pictures and logs with this machine's paths. Do not publish it.
set -euo pipefail
trap 'status=$?; echo "FAIL: line $LINENO exited $status: $BASH_COMMAND" >&2' ERR
[[ ${GITHUB_ACTIONS:-} == true || ${DOGFOOD_ALLOW_LOCAL:-} == 1 ]] ||
  { echo "hosted.sh is for a hosted Mac: it opens windows on this one. Set DOGFOOD_ALLOW_LOCAL=1 to run it here." >&2; exit 2; }
here="$(cd -- "$(dirname -- "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
source "$here/../preview/disk-image.sh"
preview="${1:?preview DMG}" effort="${2:?packaged Effort.app}" evidence="${3:?evidence folder}" released="${4:-}"
# The real path: a process names itself by it, and /tmp is a link on a Mac.
work="$(cd "$(mktemp -d "${RUNNER_TEMP:-/tmp}/rune-hosted.XXXXXX")" && pwd -P)"
stage='' mounted=false
finish() {
  status=$?
  if [[ $mounted == true ]]; then hdiutil detach -quiet "$work/volume" || true; fi
  if [[ -n $stage ]]; then
    bash "$stage/cleanup.sh" || true
    mkdir -p "$evidence"
    cp -R "$stage/evidence/." "$evidence/" || true
    cp "$stage"/*.log "$evidence/" 2>/dev/null || true
    cp "$stage/rex-state/unexpected.log" "$evidence/" 2>/dev/null || true
    if [[ $status != 0 ]]; then
      for name in owner rune-1 rune-2 electron-1 electron-2; do
        if [[ -s "$evidence/$name.log" ]]; then echo "--- $name.log"; tail -n 20 "$evidence/$name.log"; fi
      done >&2
    fi
    # Two more apps with Effort's name are not left lying around. The rest of the stage stays to be looked at.
    for _ in {1..50}; do pgrep -f "$stage/(apps|electron)/" >/dev/null || break; sleep 0.2; done
    rm -rf -- "${stage:?}/apps" "${stage:?}/electron"
  fi
  rm -rf -- "${work:?}"
  exit "$status"
}
trap finish EXIT

mkdir -p "$work"/{volume,bin,released}
copy_app() { # DMG, name in it, folder
  disk_image attach -readonly -nobrowse -noautoopen -mountpoint "$work/volume" "$1"
  mounted=true
  ditto "$work/volume/$2" "$3/$2"
  disk_image detach "$work/volume"
  mounted=false
}
copy_app "$preview" "Effort Rune Preview.app" "$work"
app="$work/Effort Rune Preview.app"
ditto "$effort" "$work/Effort.app"
window="$work/Effort.app"
if [[ -n $released ]]; then
  copy_app "$released" "Effort.app" "$work/released"
  window="$work/released/Effort.app"
fi
revision="$(plutil -extract EffortSourceRevision raw -o - "$app/Contents/Info.plist")"
version() { plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist"; }
echo "rehearsal: preview commit $revision; engine from Effort $(version "$work/Effort.app"); window Effort $(version "$window")"

cp "$here/scripted-rex.mjs" "$work/bin/rex"
chmod 700 "$work/bin/rex"
export PATH="$work/bin:$PATH"
stage="$(bash "$here/stage.sh" "$work/Effort.app" 5377 "$window")"
source "$stage/env.sh"

# Reported, not required, until it has passed on a hosted Mac once.
ax=0
bash "$here/ax-probe.sh" "$app" "$stage/evidence/ax" || ax=$?
[[ $ax == 0 ]] || echo "::warning::macOS accessibility probe exited $ax (3: access refused, 4: no window or control)"

DOGFOOD_RUNE="$app" DOGFOOD_PLAYWRIGHT="$repo/apps/desktop" DOGFOOD_REVISION="$revision" \
  DOGFOOD_CDP_PORT=5378 DOGFOOD_BRIDGE_PORT=5379 node "$here/pair.mjs"

if [[ -s "$stage/rex-state/unexpected.log" ]]; then
  echo "FAIL: Rex calls the script does not know:" >&2
  cat "$stage/rex-state/unexpected.log" >&2
  exit 1
fi
jq -se 'any(.event == "done")
  and any(.event == "rune-draft-after-restart" and .same)
  and ([.[] | select(.event == "receipt" and .name == "4-after-rollback")] | length == 1 and .[0].answers == 1 and .[0].typedIntoB == 0)
  and ([.[] | select(.event == "receipt") | .workers] | unique | length == 1)' "$stage/evidence/pair.jsonl" >/dev/null ||
  { echo "FAIL: the receipts do not show one answer, the kept draft and the same workers" >&2; exit 1; }
# A window that drew nothing compresses to far less than this.
for shot in rune-1-b-reconnected rune-2-about; do
  [[ -n $(find "$stage/evidence/$shot.png" -size +20k) ]] || { echo "FAIL: $shot.png looks empty" >&2; exit 1; }
done
echo "PASS hosted rehearsal: restart, reconnect, draft kept across the restart, About names both builds, and Effort $(version "$window") answered on the same engine (scripted Rex)"
