#!/usr/bin/env bash
# The paired code-block proof's disposable stage (EFT-383). Its Rex server, Effort config, state and
# owner are its own: the user's Rex sessions, ~/.rex-effort, daily transcripts and port 5199 are never
# read or touched. Workers A and B each bind a synthetic transcript with fenced blocks (worker.py).
# Prints the stage path; source its env.sh, and run its cleanup.sh when done.
#
#   scripts/code-block/stage.sh /abs/engine/node/dist/bin/rex-effort-engine
set -euo pipefail
umask 077
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
here="$(cd -- "$(dirname -- "$0")" && pwd)"
stage="$(cd "$(mktemp -d /tmp/eft383.XXXXXX)" && pwd -P)"
mkdir -p "$stage"/{config/efforts,state,rex-state,bin,evidence,rune-state,electron-profile}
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
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE

export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
printf '#!/bin/sh\nREX_SERVER=%q exec %q "$@"\n' "$REX_SERVER" "$rex_bin" > "$stage/bin/rex"
chmod 700 "$stage/bin/rex"
export PATH="$stage/bin:$PATH"
"$rex_bin" server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]

export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" CODE_ENGINE_ENTRY="$engine"
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$CODE_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$CODE_ENGINE_ENTRY" serve --connect-only ;;
  *) exec node "$CODE_ENGINE_ENTRY" "$@" ;;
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
for _ in {1..60}; do [[ -S "$REX_EFFORT_STATE/serve.sock" ]] && break; kill -0 "$owner"; sleep 0.15; done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in PATH REX_SERVER REX_CONFIG REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE CODE_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export CODE_STAGE=%q CODE_EFFORT=%q CODE_OWNER=%q\n' "$stage" "$effort" "$owner"
} > "$stage/env.sh"

block() { # name
  rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg n "$1" --arg w "$here/worker.py" --arg stage "$stage" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:("Worker " + $n),
      options:{command:["/usr/bin/python3","-I",$w,$stage,$n],cwd:$stage,login:false,interactive:false}}')" | jq -er '.block_id'
}
a="$(block A)"; b="$(block B)"
printf 'export CODE_BLOCKS=%q\n' "$a $b" >> "$stage/env.sh"
for f in A B; do
  for _ in {1..60}; do jq -e --arg p "$stage/transcript-$f.jsonl" '[.transcripts[]?.transcript_path] | index($p)' "$REX_EFFORT_STATE"/*/state.json "$REX_EFFORT_STATE"/state*.json >/dev/null 2>&1 && break; sleep 0.2; done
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
