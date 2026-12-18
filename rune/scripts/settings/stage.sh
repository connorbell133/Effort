#!/usr/bin/env bash
# Start only while holding the shared Mac slot. Prints the disposable stage path. Nothing here reads
# or writes the user's ~/.rex-effort, and port 5199 is never used. The stage runs its own Rex server
# (REX_SERVER), so no client sees the user's sessions. Two private owners, each with its own
# REX_EFFORT_HOME, state, engine, Rex session and one idle shell block:
#   a/  this Mac's host ("local") for both clients;
#   b/  the connection "studio": Rune reaches it through EFFORT_RUNE_HOSTS, the renderer through
#       a's burst.json `hosts` and b's own gateway.
#
#   stage.sh ENGINE_ENTRY PORT_A PORT_B [same]
# ENGINE_ENTRY is a built engine/node/dist/bin/rex-effort-engine; the ports are the two gateways',
# leased with `rex-effort port`. `same` names studio's effort as the local one (Settings → Effort's
# namesakes, effort.mjs).
set -euo pipefail
umask 077
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/eft364.XXXXXX)"
tag="$(basename "$stage" | cut -d. -f2)"
rex_bin="$(command -v rex)"
mkdir -p "$stage/evidence" "$stage/rune-state"
port_a="${2:?Pass the leased port for the reference gateway}"
port_b="${3:?Pass the leased port for the studio gateway}"
[[ "$port_a" != 5199 && "$port_b" != 5199 && "$port_a" != "$port_b" ]]
owners=()
rex_pid=
cleanup_failed() {
  for pid in "${owners[@]}"; do kill "$pid" 2>/dev/null || true; done
  if [[ -n "$rex_pid" ]]; then kill "$rex_pid" 2>/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE

# The stage's own Rex server: no saved sessions, no user config, a socket only this user can open.
mkdir -p "$stage/rex/state"
: > "$stage/rex/init.lua"
"$rex_bin" server run --listen "unix://$stage/rex/server.sock" --state-dir "$stage/rex/state" \
  --restore=false --config "$stage/rex/init.lua" > "$stage/rex/server.log" 2>&1 &
rex_pid=$!
printf '%s\n' "$rex_pid" > "$stage/rex/server.pid"
export REX_SERVER="unix://$stage/rex/server.sock"
for _ in {1..80}; do
  if [[ -S "$stage/rex/server.sock" ]]; then break; fi
  kill -0 "$rex_pid"
  sleep 0.15
done
[[ -S "$stage/rex/server.sock" ]]
# Every rex the stage runs, and any its owners' workers spawn, reaches only this server: a stage-only
# rex first on PATH names the socket itself, since a worker's sanitized environment drops REX_SERVER.
mkdir -p "$stage/bin"
printf '#!/bin/sh\nexec %q --autostart=false --server %q "$@"\n' "$rex_bin" "$REX_SERVER" > "$stage/bin/rex"
chmod 700 "$stage/bin/rex"
export PATH="$stage/bin:$PATH"

# owner DIR EFFORT HOSTS_JSON: a private owner with one effort, its project repo and one idle block.
owner() {
  local dir="$stage/$1" effort="$2" hosts="$3"
  mkdir -p "$dir/config/efforts" "$dir/state" "$dir/repo"
  git -C "$dir/repo" init -q
  local sid
  sid="$(rex api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
  jq -n --argjson hosts "$hosts" 'if $hosts == {} then {} else {hosts:$hosts} end' > "$dir/config/burst.json"
  jq -n --arg label "$effort" --arg sid "$sid" --arg root "$dir/repo" \
    '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker A$",role:"agent"}],project:{host:"local",root:$root}}' \
    > "$dir/config/efforts/$effort.json"
  cat > "$dir/engine" <<ENGINE
#!/usr/bin/env bash
set -euo pipefail
export REX_EFFORT_HOME=$(printf %q "$dir/config") REX_EFFORT_STATE=$(printf %q "$dir/state")
export REX_EFFORT_ENGINE_EXECUTABLE=$(printf %q "$dir/engine") REX_SERVER=$(printf %q "$REX_SERVER")
export PATH=$(printf %q "$stage/bin"):\$PATH
case "\${2:-}" in
  --daemon) exec node $(printf %q "$engine") serve --daemon ;;
  --connect-only|--connect) exec node $(printf %q "$engine") serve --connect-only ;;
  *) exec node $(printf %q "$engine") "\$@" ;;
esac
ENGINE
  chmod 700 "$dir/engine"
  "$dir/engine" serve --daemon > "$dir/owner.log" 2>&1 &
  local pid=$!
  owners+=("$pid")
  printf '%s\n' "$pid" > "$dir/owner.pid"
  for _ in {1..60}; do
    if [[ -S "$dir/state/serve.sock" ]]; then break; fi
    kill -0 "$pid"
    sleep 0.15
  done
  [[ -S "$dir/state/serve.sock" ]]
  rex api call session.new_block "$(jq -nc --arg sid "$sid" --arg cwd "$dir/repo" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:"Worker A",options:{command:["/bin/sh","-c","echo idle; exec sleep 7200"],cwd:$cwd,login:false,interactive:false}}')" \
    | jq -er '.block_id' > "$dir/block"
  printf '%s\n' "$sid" > "$dir/session"
}

effort_a="Rune364-$tag"
effort_b="Studio364-$tag"
if [[ "${4:-}" == same ]]; then effort_b="$effort_a"; fi
owner a "$effort_a" "$(jq -nc --arg url "http://127.0.0.1:$port_b" '{studio:$url}')"
owner b "$effort_b" '{}'
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  printf 'export REX_EFFORT_HOME=%q REX_EFFORT_STATE=%q REX_EFFORT_ENGINE_EXECUTABLE=%q\n' \
    "$stage/a/config" "$stage/a/state" "$stage/a/engine"
  printf 'export EFFORT_RUNE_HOSTS=%q\n' "$(jq -nc --arg e "$stage/b/engine" '{studio:[$e,"serve","--connect-only"]}')"
  printf 'export PATH=%q REX_SERVER=%q\n' "$PATH" "$REX_SERVER"
  printf 'export SETTINGS_STAGE=%q SETTINGS_EFFORT=%q SETTINGS_STUDIO_EFFORT=%q\n' "$stage" "$effort_a" "$effort_b"
  printf 'export SETTINGS_PORT=%q SETTINGS_STUDIO_PORT=%q\n' "$port_a" "$port_b"
} > "$stage/env.sh"
{
  printf '#!/usr/bin/env bash\nset -uo pipefail\n'
  printf 'chmod -R u+w %q %q\n' "$stage/a/config" "$stage/b/config"
  for dir in a b; do
    printf 'socket=%q; owner="$(cat %q)"\n' "$stage/$dir/state/serve.sock" "$stage/$dir/owner.pid"
    printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
  done
  printf 'rex=%q; rex_pid="$(cat %q)"\n' "$stage/rex/server.sock" "$stage/rex/server.pid"
  printf 'if [[ -S "$rex" && "$(lsof -t "$rex" | sort -u)" == *"$rex_pid"* ]]; then kill "$rex_pid"; fi\n'
} > "$stage/cleanup.sh"
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
