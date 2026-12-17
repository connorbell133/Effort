#!/usr/bin/env bash
# Start only while holding the shared Mac slot. Prints the disposable stage path. Nothing here reads
# or writes the user's ~/.rex-effort: the owner, config, project setup and state are the stage's own.
# One plain Rex session stands for the effort; no block runs in it.
#
#   stage.sh ENGINE_ENTRY      (a built engine/node/dist/bin/rex-effort-engine)
set -euo pipefail
umask 077
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/eft364.XXXXXX)"
mkdir -p "$stage/config/efforts" "$stage/state" "$stage/rune-state" "$stage/evidence" "$stage/repo"
git -C "$stage/repo" init -q
rex_bin="$(command -v rex)"
effort="Rune364-$(basename "$stage" | cut -d. -f2)"
sid=
owner=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; wait "$owner" 2>/dev/null || true; fi
  if [[ -n "$sid" ]]; then "$rex_bin" --autostart=false session kill "$sid" >/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" SETTINGS_ENGINE_ENTRY="$engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$effort" --arg sid "$sid" --arg root "$stage/repo" \
  '{session:$label,session_id:$sid,orchestrator:null,recorder:null,project:{host:"local",root:$root}}' \
  > "$stage/config/efforts/$effort.json"
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$SETTINGS_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$SETTINGS_ENGINE_ENTRY" serve --connect-only ;;
  *) exec node "$SETTINGS_ENGINE_ENTRY" "$@" ;;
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
  for key in REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE SETTINGS_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export PATH=%q\n' "$PATH"
  printf 'export SETTINGS_STAGE=%q SETTINGS_EFFORT=%q SETTINGS_SESSION=%q\n' "$stage" "$effort" "$sid"
} > "$stage/env.sh"
{
  printf '#!/usr/bin/env bash\nset -euo pipefail\n'
  printf 'chmod -R u+w %q\n' "$stage/config"
  printf 'socket=%q\nowner="$(cat %q)"\n' "$REX_EFFORT_STATE/serve.sock" "$stage/owner.pid"
  printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
  printf '%q --autostart=false session kill %q\n' "$rex_bin" "$sid"
} > "$stage/cleanup.sh"
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
