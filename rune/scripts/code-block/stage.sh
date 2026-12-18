#!/usr/bin/env bash
# The paired code-block proof's disposable stage (EFT-383), on host `local` of a private Rex server. Its
# Effort config, state and owner are its own: the user's Rex sessions, ~/.rex-effort, daily transcripts,
# daily Effort app and port 5199 are never read or touched. Workers A and B each bind a synthetic
# transcript with fenced blocks (worker.py). Prints the stage path; source its env.sh, run cleanup.sh after.
#
#   scripts/code-block/stage.sh /abs/Effort.app
#
# Effort.app is a freshly packaged desktop (never an installed one). As the EFT-368 dogfood stage does, the
# stage keeps two APFS clones: apps/Effort.app (Effort's identity, run only as Node for the engine) and
# electron/Effort EFT383.app (a test bundle ID, so the reference window shares no macOS state with the
# daily app). The stage folder is 0700 and holds the pasteboard snapshot, if the driver takes one.
set -euo pipefail
umask 077
src="${1:?Pass a freshly packaged Effort.app}"
[[ "$src" == /* && -d "$src/Contents" ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$src/Contents/Info.plist")" == com.connorbell133.effort ]]
case "$src" in /Applications/*|"$HOME"/Applications/*) echo "use a fresh build, never an installed app" >&2; exit 1 ;; esac
here="$(cd -- "$(dirname -- "$0")" && pwd)"
stage="$(cd "$(mktemp -d /tmp/eft383.XXXXXX)" && pwd -P)"
mkdir -p "$stage"/{config/efforts,state,rex-state,bin,evidence,apps,electron,rune-state,electron-profile}
: > "$stage/rex-init.lua"
effort="Code-$(basename "$stage" | cut -d. -f2)"
# A burst block's PATH carries Effort's Git guard, which needs its supervisor: the stage uses the system's.
PATH="$(printf %s "$PATH" | tr : '\n' | grep -v rex-effort-guard | paste -sd: -)"
rex_bin="$(command -v rex)"
rex_pid='' owner=''
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; fi
  if [[ -n "$rex_pid" ]]; then kill "$rex_pid" 2>/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE REX_EFFORT_BRIDGE_PASSWORD

# Clones cost no space on APFS. The reference copy gets a test bundle ID and a fresh ad hoc signature; its
# CFBundleName stays, because Electron finds its helper apps by that name.
cp -cR "$src" "$stage/apps/Effort.app"
eapp="$stage/electron/Effort EFT383.app"
cp -cR "$src" "$eapp"
plutil -replace CFBundleIdentifier -string com.connorbell133.effort.eft383 "$eapp/Contents/Info.plist"
codesign --force --sign - "$eapp" 2>/dev/null
codesign --verify "$eapp"
runtime="$stage/apps/Effort.app/Contents/MacOS/Effort"
res="$stage/apps/Effort.app/Contents/Resources"

export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
printf '#!/bin/sh\nREX_SERVER=%q exec %q "$@"\n' "$REX_SERVER" "$rex_bin" > "$stage/bin/rex"
chmod 700 "$stage/bin/rex"
export PATH="$stage/bin:$PATH"
"$rex_bin" server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]

export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state" REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine"
export CODE_RUNTIME="$runtime" CODE_ENGINE="$res/bin/rex-effort-engine"
# Clients attach only (--connect-only): the owner is the stage's.
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
export ELECTRON_RUN_AS_NODE=1
case "${2:-}" in
  --daemon) exec "$CODE_RUNTIME" "$CODE_ENGINE" serve --daemon ;;
  --connect-only|--connect) exec "$CODE_RUNTIME" "$CODE_ENGINE" serve --connect-only ;;
  *) exec "$CODE_RUNTIME" "$CODE_ENGINE" "$@" ;;
esac
ENGINE
chmod 700 "$stage/engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$effort" --arg sid "$sid" \
  '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker ",role:"agent"}]}' \
  > "$stage/config/efforts/$effort.json"
"$stage/engine" serve --daemon > "$stage/owner.log" 2>&1 &
owner=$!
for _ in {1..80}; do [[ -S "$REX_EFFORT_STATE/serve.sock" ]] && break; kill -0 "$owner"; sleep 0.15; done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in PATH REX_SERVER REX_CONFIG REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE CODE_RUNTIME CODE_ENGINE; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export CODE_STAGE=%q CODE_EFFORT=%q CODE_OWNER=%q CODE_ELECTRON=%q CODE_SOURCE_APP=%q\n' \
    "$stage" "$effort" "$owner" "$eapp" "$src"
} > "$stage/env.sh"

block() { # name
  rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg n "$1" --arg w "$here/worker.py" --arg stage "$stage" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:("Worker " + $n),
      options:{command:["/usr/bin/python3","-I",$w,$stage,$n],cwd:$stage,login:false,interactive:false}}')" | jq -er '.block_id'
}
a="$(block A)"; b="$(block B)"
printf 'export CODE_BLOCKS=%q\n' "$a $b" >> "$stage/env.sh"
for f in A B; do
  for _ in {1..80}; do grep -qF "$stage/transcript-$f.jsonl" "$REX_EFFORT_STATE/$effort/state.json" 2>/dev/null && break; sleep 0.2; done
  grep -qF "$stage/transcript-$f.jsonl" "$REX_EFFORT_STATE/$effort/state.json"
done

cat > "$stage/cleanup.sh" <<CLEANUP
#!/usr/bin/env bash
# Stops only this stage's session, owner and Rex server, by the IDs and PIDs it started.
REX_SERVER=$(printf %q "$REX_SERVER") $(printf %q "$rex_bin") --autostart=false session kill $(printf %q "$sid") >/dev/null 2>&1 || true
kill $owner 2>/dev/null || true
kill $rex_pid 2>/dev/null || true
CLEANUP
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
