#!/usr/bin/env bash
# Start only after the shared native slot is available. Prints the disposable stage path.
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "$0")" && pwd)"
engine="${1:?Pass the installed engine entry point (the Node executable script)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/eft357.XXXXXX)"
mkdir -p "$stage/config/efforts" "$stage/state"
rex_bin="$(command -v rex)"
proof_effort="Rune357-$(basename "$stage" | cut -d. -f2)"
sid=
owner=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; wait "$owner" 2>/dev/null || true; fi
  if [[ -n "$sid" ]]; then "$rex_bin" --autostart=false session kill "$sid" >/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" RUNE_TERMINAL_ENGINE_ENTRY="$engine"
export RUNE_TERMINAL_HOST=local RUNE_TERMINAL_EFFORT="$proof_effort" RUNE_TERMINAL_NAME=EFT357-Terminal
export RUNE_TERMINAL_LOG="$stage/operations.jsonl"
# Create a detached, unowned grid with no Rex foreground window. Both clients target its exact ID.
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$proof_effort" '{label:$label}')" | jq -er '.session_id')"
new_worker() {
  rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg name "$1" --arg python "$(command -v python3)" --arg script "$here/workload.py" --arg ledger "$stage/ledger-$1.jsonl" --arg cwd "$stage" '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:$name,options:{command:[$python,$script,$ledger],cwd:$cwd,login:false,interactive:false}}')" | jq -er '.block_id'
}
block="$(new_worker "$RUNE_TERMINAL_NAME")"
if [[ "${RUNE_TERMINAL_STAGE_TWO_WORKERS:-0}" == 1 ]]; then
  RUNE_TERMINAL_ALT_BLOCK="$(new_worker EFT358-Terminal-B)"
fi
export RUNE_TERMINAL_SESSION="$sid" RUNE_TERMINAL_BLOCK="$block"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$proof_effort" --arg sid "$sid" '{session:$label,session_id:$sid,orchestrator:null,recorder:null}' > "$stage/config/efforts/$proof_effort.json"
cat > "$REX_EFFORT_ENGINE_EXECUTABLE" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$RUNE_TERMINAL_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$RUNE_TERMINAL_ENGINE_ENTRY" serve --connect-only < <(tee -a "$RUNE_TERMINAL_LOG") ;;
  *) exit 2 ;;
esac
ENGINE
chmod 700 "$REX_EFFORT_ENGINE_EXECUTABLE"
"$REX_EFFORT_ENGINE_EXECUTABLE" serve --daemon > "$stage/owner.log" 2>&1 &
owner=$!
# The decision driver restarts the owner for its reconnect check and records the new PID here.
printf '%s\n' "$owner" > "$stage/owner.pid"
for _ in {1..50}; do
  if [[ -S "$REX_EFFORT_STATE/serve.sock" ]]; then break; fi
  kill -0 "$owner"
  sleep 0.15
done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  printf 'unset RUNE_TERMINAL_ALT_{HOST,EFFORT,SESSION,BLOCK,NAME}\n'
  if [[ "${RUNE_TERMINAL_STAGE_TWO_WORKERS:-0}" == 1 ]]; then
    printf 'export RUNE_TERMINAL_ALT_HOST=local RUNE_TERMINAL_ALT_EFFORT=%q RUNE_TERMINAL_ALT_SESSION=%q RUNE_TERMINAL_ALT_BLOCK=%q RUNE_TERMINAL_ALT_NAME=EFT358-Terminal-B\n' \
      "$proof_effort" "$sid" "$RUNE_TERMINAL_ALT_BLOCK"
  fi
  for key in REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE RUNE_TERMINAL_ENGINE_ENTRY RUNE_TERMINAL_LOG RUNE_TERMINAL_{HOST,EFFORT,NAME,SESSION,BLOCK}; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
} > "$stage/env.sh"
{
  printf '#!/usr/bin/env bash\nset -euo pipefail\n'
  printf 'socket=%q\nowner="$(cat %q)"\n' "$REX_EFFORT_STATE/serve.sock" "$stage/owner.pid"
  printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
  printf '%q --autostart=false session kill %q\n' "$rex_bin" "$sid"
} > "$stage/cleanup.sh"
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
