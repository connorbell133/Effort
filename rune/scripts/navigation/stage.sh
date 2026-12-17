#!/usr/bin/env bash
# The paired navigation proof's disposable stage. Start it only while holding the shared Mac slot.
# Its Rex server, Effort config, state and owner are its own: the user's Rex sessions, ~/.rex-effort
# and port 5199 are never read or touched. Prints the stage path; source its env.sh to use it.
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "$0")" && pwd)"
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/eft365.XXXXXX)"
mkdir -p "$stage/config/efforts" "$stage/state" "$stage/rex-state" "$stage/raw"
: > "$stage/rex-init.lua"
effort="Nav365-$(basename "$stage" | cut -d. -f2)"
rex_pid=
owner=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; fi
  if [[ -n "$rex_pid" ]]; then kill "$rex_pid" 2>/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
rex server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" NAVIGATION_ENGINE_ENTRY="$engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$effort" --arg sid "$sid" \
  '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker ",role:"agent"}]}' \
  > "$stage/config/efforts/$effort.json"
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$NAVIGATION_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$NAVIGATION_ENGINE_ENTRY" serve --connect-only ;;
  *) exec node "$NAVIGATION_ENGINE_ENTRY" "$@" ;;
esac
ENGINE
chmod 700 "$stage/engine"
"$stage/engine" serve --daemon > "$stage/owner.log" 2>&1 &
owner=$!
for _ in {1..50}; do [[ -S "$REX_EFFORT_STATE/serve.sock" ]] && break; kill -0 "$owner"; sleep 0.15; done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
# Idle workers, enough that the sidebar list scrolls in a 1000-point window.
blocks=()
for n in A $(seq 2 "${NAVIGATION_WORKERS:-30}"); do
  blocks+=("$(rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg n "$n" --arg cwd "$stage" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:("Worker " + $n),
      options:{command:["/bin/sh","-c",("echo Worker " + $n + " is idle.; exec sleep 3600")],cwd:$cwd,login:false,interactive:false}}')" \
    | jq -er '.block_id')")
done
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in REX_SERVER REX_CONFIG REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE NAVIGATION_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export NAVIGATION_STAGE=%q NAVIGATION_EFFORT=%q NAVIGATION_SESSION=%q\n' "$stage" "$effort" "$sid"
  printf 'export NAVIGATION_BLOCKS=%q\n' "${blocks[*]}"
} > "$stage/env.sh"
printf '%s\n' "$rex_pid" > "$stage/rex.pid"
printf '%s\n' "$owner" > "$stage/owner.pid"
cat > "$stage/cleanup.sh" <<CLEANUP
#!/usr/bin/env bash
# Stops only this stage's session, owner and Rex server, by the IDs and PIDs it started.
REX_SERVER=$(printf %q "$REX_SERVER") rex --autostart=false session kill $(printf %q "$sid") >/dev/null 2>&1 || true
kill $(printf %q "$owner") 2>/dev/null || true
kill $(printf %q "$rex_pid") 2>/dev/null || true
CLEANUP
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
