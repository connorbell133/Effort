#!/usr/bin/env bash
# Start only while holding the shared Mac slot. Prints the disposable stage path. Nothing here reads
# or writes the user's ~/.rex-effort, and port 5199 is never used. Two private owners, each with its
# own REX_EFFORT_HOME, state, engine, Rex session and one idle shell block:
#   a/  this Mac's host ("local") for both clients;
#   b/  the connection "studio": Rune reaches it through EFFORT_RUNE_HOSTS, the renderer through
#       a's burst.json `hosts` and b's own gateway.
#
#   stage.sh ENGINE_ENTRY PORT_A PORT_B
# ENGINE_ENTRY is a built engine/node/dist/bin/rex-effort-engine; the ports are the two gateways',
# leased with `rex-effort port`.
set -euo pipefail
umask 077
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(mktemp -d /tmp/eft364.XXXXXX)"
tag="$(basename "$stage" | cut -d. -f2)"
rex_bin="$(command -v rex)"
mkdir -p "$stage/evidence" "$stage/rune-state"
port_a="${2:?Pass the reference gateway's leased port}"
port_b="${3:?Pass the studio gateway's leased port}"
[[ "$port_a" != 5199 && "$port_b" != 5199 && "$port_a" != "$port_b" ]]
owners=()
sessions=()
cleanup_failed() {
  for pid in "${owners[@]}"; do kill "$pid" 2>/dev/null || true; done
  for sid in "${sessions[@]}"; do "$rex_bin" --autostart=false session kill "$sid" >/dev/null || true; done
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE

# owner DIR EFFORT HOSTS_JSON: a private owner with one effort, its project repo and one idle block.
owner() {
  local dir="$stage/$1" effort="$2" hosts="$3"
  mkdir -p "$dir/config/efforts" "$dir/state" "$dir/repo"
  git -C "$dir/repo" init -q
  local sid
  sid="$("$rex_bin" --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
  sessions+=("$sid")
  jq -n --argjson hosts "$hosts" 'if $hosts == {} then {} else {hosts:$hosts} end' > "$dir/config/burst.json"
  jq -n --arg label "$effort" --arg sid "$sid" --arg root "$dir/repo" \
    '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker A$",role:"agent"}],project:{host:"local",root:$root}}' \
    > "$dir/config/efforts/$effort.json"
  cat > "$dir/engine" <<ENGINE
#!/usr/bin/env bash
set -euo pipefail
export REX_EFFORT_HOME=$(printf %q "$dir/config") REX_EFFORT_STATE=$(printf %q "$dir/state")
export REX_EFFORT_ENGINE_EXECUTABLE=$(printf %q "$dir/engine")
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
  "$rex_bin" --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg cwd "$dir/repo" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:"Worker A",options:{command:["/bin/sh","-c","echo idle; exec sleep 7200"],cwd:$cwd,login:false,interactive:false}}')" \
    | jq -er '.block_id' > "$dir/block"
  printf '%s\n' "$sid" > "$dir/session"
}

effort_a="Rune364-$tag"
effort_b="Studio364-$tag"
owner a "$effort_a" "$(jq -nc --arg url "http://127.0.0.1:$port_b" '{studio:$url}')"
owner b "$effort_b" '{}'
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  printf 'export REX_EFFORT_HOME=%q REX_EFFORT_STATE=%q REX_EFFORT_ENGINE_EXECUTABLE=%q\n' \
    "$stage/a/config" "$stage/a/state" "$stage/a/engine"
  printf 'export EFFORT_RUNE_HOSTS=%q\n' "$(jq -nc --arg e "$stage/b/engine" '{studio:[$e,"serve","--connect-only"]}')"
  printf 'export PATH=%q\n' "$PATH"
  printf 'export SETTINGS_STAGE=%q SETTINGS_EFFORT=%q SETTINGS_STUDIO_EFFORT=%q\n' "$stage" "$effort_a" "$effort_b"
  printf 'export SETTINGS_PORT=%q SETTINGS_STUDIO_PORT=%q\n' "$port_a" "$port_b"
} > "$stage/env.sh"
{
  printf '#!/usr/bin/env bash\nset -uo pipefail\n'
  printf 'chmod -R u+w %q %q\n' "$stage/a/config" "$stage/b/config"
  for dir in a b; do
    printf 'socket=%q; owner="$(cat %q)"\n' "$stage/$dir/state/serve.sock" "$stage/$dir/owner.pid"
    printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
    printf '%q --autostart=false session kill "$(cat %q)"\n' "$rex_bin" "$stage/$dir/session"
  done
} > "$stage/cleanup.sh"
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
