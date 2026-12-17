#!/usr/bin/env bash
# Start only while holding mac-live-slot. Prints the disposable stage path. Two efforts share one
# throwaway repo: Atlas's live burst made `login`; its closed burst made `handover`, where Beacon's
# live burst works now; Beacon's burst made `api`. Nothing reads or writes the user's ~/.rex-effort.
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "$0")" && pwd)"
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
[[ "$engine" == /* && -f "$engine" ]]
stage="$(cd "$(mktemp -d /tmp/eft362.XXXXXX)" && pwd -P)"
mkdir -p "$stage/config/efforts" "$stage/state" "$stage/rune-state" "$stage/evidence" "$stage/w"
rex_bin="$(command -v rex)"
tag="$(basename "$stage" | cut -d. -f2)"
atlas="Atlas-$tag" beacon="Beacon-$tag"
sids=() owner=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; fi
  for sid in "${sids[@]}"; do "$rex_bin" --autostart=false session kill "$sid" >/dev/null || true; done
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" OPERATOR_ENGINE_ENTRY="$engine"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
app="$stage/app"
git init -q -b main "$app"
printf 'Disposable repo for the EFT-362 dashboard proof.\n' > "$app/README.md"
git -C "$app" add README.md
git -C "$app" -c user.name=Proof -c user.email=proof@example.invalid commit -qm init
base="$(git -C "$app" rev-parse HEAD)"
for b in login handover api; do git -C "$app" worktree add -q -b "$b" "$stage/w/$b"; done
printf 'draft\n' > "$stage/w/login/notes.md"

session() { rex --autostart=false api call session.create "$(jq -nc --arg l "$1" '{label:$l}')" | jq -er .session_id; }
block() { # session label cwd
  rex --autostart=false api call session.new_block "$(jq -nc --arg s "$1" --arg l "$2" --arg c "$3" \
    '{session_id:$s,flavor:"com.superlogical.terminal.shell",label:$l,options:{command:["/bin/bash","-c","echo idle; exec sleep 1800"],cwd:$c,login:false,interactive:false}}')" | jq -er .block_id
}
a_sid="$(session "$atlas")"; sids+=("$a_sid")
b_sid="$(session "$beacon")"; sids+=("$b_sid")
a_lead="$(block "$a_sid" "Atlas lead" "$app")"
a_worker="$(block "$a_sid" "Worker A" "$stage/w/login")"
b_lead="$(block "$b_sid" "Beacon lead" "$app")"
b_api="$(block "$b_sid" "api" "$stage/w/api")"
b_hand="$(block "$b_sid" "handover-2" "$stage/w/handover")"
printf '{}\n' > "$stage/config/burst.json"
conf() { jq -n --arg l "$1" --arg s "$2" --arg o "$3" --arg m "$4" \
  '{session:$l,session_id:$s,orchestrator:$o,recorder:null,roles:[{match:$m,role:"agent"}]}' > "$stage/config/efforts/$1.json"; }
conf "$atlas" "$a_sid" "Atlas lead" '^Worker [AC]$'
conf "$beacon" "$b_sid" "Beacon lead" '^(api|handover-2)$'
rec() { jq -n --arg n "$1" --arg d "$2" --arg b "$3" --arg c "$base" --arg p "$app" \
  '{name:$n,dir:$d,branch:$b,base:"main",base_commit:$c,parent_checkout:$p}'; }
mkdir -p "$stage/state/$atlas" "$stage/state/$beacon"
jq -n --arg w "$a_worker" --argjson login "$(rec "Worker A" "$stage/w/login" login)" \
  --argjson old "$(rec "handover-1" "$stage/w/handover" handover)" \
  '{spawned:{($w):$login},archived:{"handover-1":($old+{closed_at:"2026-12-16T09:00:00Z"})}}' > "$stage/state/$atlas/state.json"
jq -n --arg a "$b_api" --arg h "$b_hand" --argjson api "$(rec api "$stage/w/api" api)" --arg d "$stage/w/handover" \
  '{spawned:{($a):$api,($h):{name:"handover-2",dir:$d}}}' > "$stage/state/$beacon/state.json"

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
for _ in {1..60}; do [[ -S "$REX_EFFORT_STATE/serve.sock" ]] && break; kill -0 "$owner"; sleep 0.15; done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE OPERATOR_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export PATH=%q\n' "$PATH"
  printf 'export PROOF_STAGE=%q PROOF_ATLAS=%q PROOF_BEACON=%q PROOF_ATLAS_SID=%q PROOF_APP=%q\n' "$stage" "$atlas" "$beacon" "$a_sid" "$app"
} > "$stage/env.sh"
# The Board change during an open preview: Worker C starts in Atlas's main checkout.
cat > "$stage/change.sh" <<CHANGE
#!/usr/bin/env bash
set -euo pipefail
rex --autostart=false api call session.new_block "\$(jq -nc --arg s $(printf %q "$a_sid") --arg c $(printf %q "$app") \
  '{session_id:\$s,flavor:"com.superlogical.terminal.shell",label:"Worker C",options:{command:["/bin/bash","-c","echo idle; exec sleep 1800"],cwd:\$c,login:false,interactive:false}}')" | jq -er .block_id
CHANGE
{
  printf '#!/usr/bin/env bash\nset -uo pipefail\n'
  printf 'socket=%q\nowner="$(cat %q)"\n' "$REX_EFFORT_STATE/serve.sock" "$stage/owner.pid"
  printf 'if [[ -S "$socket" && "$(lsof -t "$socket" | sort -u)" == "$owner" ]]; then kill "$owner"; fi\n'
  for sid in "${sids[@]}"; do printf '%q --autostart=false session kill %q\n' "$rex_bin" "$sid"; done
} > "$stage/cleanup.sh"
# Read-only: what an Archive left. The repo's worktrees, each staged folder, and both staged
# sessions' blocks (a session Archive closed reads null). Prints one JSON object.
{
  printf '#!/usr/bin/env bash\nset -uo pipefail\n'
  printf 'app=%q stage=%q atlas_sid=%q beacon_sid=%q\n' "$app" "$stage" "$a_sid" "$b_sid"
  cat <<'VERIFY'
blocks() {
  rex --autostart=false api call session.list_blocks "$(jq -nc --arg s "$1" '{session_id:$s}')" 2>/dev/null \
    | jq -c '[.blocks[]?.label] | sort' || echo null
}
folders="$(for d in app w/login w/handover w/api; do [[ -d "$stage/$d" ]] && echo "$d"; done | jq -Rsc 'split("\n") | map(select(length > 0))')"
worktrees="$(git -C "$app" worktree list --porcelain | awk '/^worktree /{print $2}' | sed "s|^$stage/||" | jq -Rsc 'split("\n") | map(select(length > 0))')"
dirty="$(git -C "$stage/w/login" status --porcelain 2>/dev/null | jq -Rsc 'split("\n") | map(select(length > 0))' || echo null)"
jq -n --argjson folders "$folders" --argjson worktrees "$worktrees" --argjson login_changes "$dirty" \
  --argjson atlas "$(blocks "$atlas_sid")" --argjson beacon "$(blocks "$beacon_sid")" \
  '{folders: $folders, worktrees: $worktrees, login_changes: $login_changes, atlas_blocks: $atlas, beacon_blocks: $beacon}'
VERIFY
} > "$stage/verify.sh"
chmod 700 "$stage/change.sh" "$stage/cleanup.sh" "$stage/verify.sh"
trap - EXIT
printf '%s\n' "$stage"
