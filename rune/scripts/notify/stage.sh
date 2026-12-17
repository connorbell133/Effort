#!/usr/bin/env bash
# The notification proof's disposable stage: its own Rex server, Effort config, state and owner,
# and one worker (Worker A) that asks a question after OPERATOR_RUNNING_SECS. Nothing here reads
# or writes the user's Rex sessions or ~/.rex-effort. Prints the stage path; source its env.sh.
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "$0")/../operator" && pwd)"
root="$(cd -- "$here/../../.." && pwd)"
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/effort-notify.XXXXXX)"
mkdir -p "$stage/config/efforts" "$stage/state" "$stage/rune-state" "$stage/evidence" "$stage/rex-state" "$stage/bin"
rex_bin="$(command -v rex)"
[[ "$rex_bin" != "$stage/bin/rex" ]]
effort="Notify-Stage-$(basename "$stage" | cut -d. -f2)"
sid=
owner=
rex_pid=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; wait "$owner" 2>/dev/null || true; fi
  if [[ -n "$rex_pid" ]]; then kill "$rex_pid" 2>/dev/null || true; wait "$rex_pid" 2>/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
# A private Rex server for this stage only: no other session can show, and nothing it does reaches
# the user's server. The stage-only rex shim pins it, because a worker the engine starts keeps PATH
# but not REX_SERVER. Harness only.
: > "$stage/rex-init.lua"
export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
"$rex_bin" server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
printf '%s\n' "$rex_pid" > "$stage/rex.pid"
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]
printf '#!/usr/bin/env bash\nexport REX_SERVER=%q REX_CONFIG=%q\nexec %q "$@"\n' "$REX_SERVER" "$REX_CONFIG" "$rex_bin" > "$stage/bin/rex"
chmod 700 "$stage/bin/rex"
export PATH="$stage/bin:$PATH"
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" OPERATOR_ENGINE_ENTRY="$engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$effort" --arg sid "$sid" '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker A$",role:"agent"}]}' > "$stage/config/efforts/$effort.json"
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$OPERATOR_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$OPERATOR_ENGINE_ENTRY" serve --connect-only ;;
  *) exec node "$OPERATOR_ENGINE_ENTRY" "$@" ;;
esac
ENGINE
chmod 700 "$stage/engine"
"$stage/engine" serve --daemon > "$stage/owner.log" 2>&1 &
owner=$!
printf '%s\n' "$owner" > "$stage/owner.pid"
for _ in {1..50}; do
  if [[ -S "$REX_EFFORT_STATE/serve.sock" ]]; then break; fi
  kill -0 "$owner"
  sleep 0.15
done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in REX_SERVER REX_CONFIG REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE OPERATOR_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export PATH=%q\n' "$PATH"
  printf 'export OPERATOR_STAGE=%q OPERATOR_EFFORT=%q OPERATOR_SESSION=%q\n' "$stage" "$effort" "$sid"
} > "$stage/env.sh"
block="$(rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg worker "$here/worker.sh" --arg stage "$stage" --arg cli "$root/bin/rex-effort" --arg ask 1 '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:"Worker A",options:{command:(if $ask == "1" then ["/bin/bash",$worker,$stage,$cli] else ["/bin/sh","-c","echo Worker ready.; exec sleep 900"] end),cwd:$stage,login:false,interactive:false}}')" | jq -er '.block_id')"
printf 'export OPERATOR_BLOCK=%q\n' "$block" >> "$stage/env.sh"
{
  printf '#!/usr/bin/env bash\nset -euo pipefail\n'
  printf 'socket=%q\nowner="$(cat %q)"\n' "$REX_EFFORT_STATE/serve.sock" "$stage/owner.pid"
  printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
  printf 'REX_SERVER=%q %q --autostart=false session kill %q >/dev/null 2>&1 || true\n' "$REX_SERVER" "$rex_bin" "$sid"
  printf 'kill %q 2>/dev/null || true\n' "$rex_pid"
} > "$stage/cleanup.sh"
chmod 700 "$stage/cleanup.sh"
printf '#!/usr/bin/env bash\ntee -a %q | %q "$@" 2>>%q\n' "$stage/evidence/relay-in.log" "$stage/engine" "$stage/evidence/relay-err.log" > "$stage/engine-tee"
chmod 700 "$stage/engine-tee"
trap - EXIT
printf '%s\n' "$stage"
