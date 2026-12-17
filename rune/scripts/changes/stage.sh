#!/usr/bin/env bash
# The paired Changes proof's disposable stage (EFT-363). Its Rex server, Effort config, state and
# owner are its own: the user's Rex sessions, ~/.rex-effort and port 5199 are never read or
# touched. Prints the stage path; source its env.sh, and run its cleanup.sh when done.
#
#   scripts/changes/stage.sh /abs/rex-effort-engine /abs/jj
#
# Workers: A and B share one Git checkout, C has its own worktree, J is a colocated Jujutsu
# repository, E is clean, S's Git reads take CHANGES_SLOW seconds, U is outside any checkout.
set -euo pipefail
umask 077
engine="${1:?Pass the built engine entry point (engine/node/dist/bin/rex-effort-engine)}"
jj="${2:?Pass a jj 0.48 binary}"
[[ "$engine" == /* && -f "$engine" && "$jj" == /* && -x "$jj" ]]
stage="$(cd "$(mktemp -d /tmp/eft363.XXXXXX)" && pwd -P)"
mkdir -p "$stage/config/efforts" "$stage/config/projects" "$stage/state" "$stage/rex-state" "$stage/bin" "$stage/evidence" "$stage/jj-home"
: > "$stage/rex-init.lua"
effort="Changes-$(basename "$stage" | cut -d. -f2)"
# A burst block's PATH carries Effort's Git guard, which needs its supervisor: the stage uses the system's.
PATH="$(printf %s "$PATH" | tr : '\n' | grep -v rex-effort-guard | paste -sd: -)"
rex_bin="$(command -v rex)" git_bin="$(command -v git)"
rex_pid= owner=
cleanup_failed() {
  if [[ -n "$owner" ]]; then kill "$owner" 2>/dev/null || true; fi
  if [[ -n "$rex_pid" ]]; then kill "$rex_pid" 2>/dev/null || true; fi
}
trap cleanup_failed EXIT
unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 JJ_CONFIG="$stage/jj-home/config.toml"
printf '[user]\nname = "Proof"\nemail = "proof@example.invalid"\n' > "$JJ_CONFIG"
commit() { git -C "$1" -c user.name=Proof -c user.email=proof@example.invalid commit -qm "$2"; }
repo() { # path
  git init -q -b main "$1"
  printf 'export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n' > "$1/total.js"
  printf 'old\n' > "$1/old.txt"
  git -C "$1" add -A && commit "$1" init
}

shared="$stage/shared"; repo "$shared"
git -C "$shared" worktree add -q -b own "$stage/own"
printf 'export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price * item.count;\n  return sum;\n}\n' > "$shared/total.js"
rm "$shared/old.txt"
printf '# Notes\nShared by Worker A and Worker B.\n' > "$shared/notes.md"
printf 'Only Worker C.\n' > "$stage/own/own.txt"
repo "$stage/clean"
repo "$stage/slow"; printf 'slow worker only\n' > "$stage/slow/slow.txt"
mkdir -p "$stage/outside"

# Recorded @ keeps what jj last snapshotted; the edit after it shows only in the live files.
repo "$stage/jj"
(cd "$stage/jj" && "$jj" git init --colocate . >/dev/null 2>&1 && printf 'recorded change\n' > recorded.txt && "$jj" status >/dev/null)
printf 'written after the snapshot\n' > "$stage/jj/live-only.txt"

# The engine's workers drop REX_SERVER, so `rex` on the owner's PATH names the stage's server.
export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
printf '#!/bin/sh\nREX_SERVER=%q exec %q "$@"\n' "$REX_SERVER" "$rex_bin" > "$stage/bin/rex"
# A Git read in `slow` waits, so a worker can be left while its diff is still being read.
cat > "$stage/bin/git" <<GIT
#!/bin/sh
case "\$(pwd -P)" in
  $stage/slow) echo "start \$\$ \$*" >> $stage/slow.log; sleep "\$(cat $stage/slow.delay 2>/dev/null || echo 0)"; echo "end \$\$" >> $stage/slow.log ;;
esac
exec $git_bin "\$@"
GIT
ln -s "$jj" "$stage/bin/jj"
chmod 700 "$stage/bin/rex" "$stage/bin/git"
export PATH="$stage/bin:$PATH"

"$rex_bin" server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]
export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state"
export REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine" CHANGES_ENGINE_ENTRY="$engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
# Only the Jujutsu repository's project opts in to jj diffs.
jq -n --arg label "$effort" --arg sid "$sid" --arg jj "$stage/jj" \
  '{session:$label,session_id:$sid,orchestrator:null,recorder:null,project:{host:"local",root:$jj},roles:[{match:"^Worker ",role:"agent"}]}' \
  > "$stage/config/efforts/$effort.json"
key="$(jq -cn --arg jj "$stage/jj" '["local",$jj]')"
jq -n --arg jj "$stage/jj" --arg key "$key" '{key:$key,name:"jj",host:"local",root:$jj,folders:[{path:$jj}],linear_projects:[],burst:{},jj_enabled:true}' \
  > "$stage/config/projects/$(printf %s "$key" | shasum -a 256 | cut -c1-64).json"
block() { # name cwd
  rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg n "$1" --arg cwd "$2" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:("Worker " + $n),
      options:{command:["/bin/sh","-c",("echo Worker " + $n + " is idle.; exec sleep 3600")],cwd:$cwd,login:false,interactive:false}}')" \
    | jq -er '.block_id'
}
a="$(block A "$shared")"; b="$(block B "$shared")"; c="$(block C "$stage/own")"
j="$(block J "$stage/jj")"; e="$(block E "$stage/clean")"; s="$(block S "$stage/slow")"; u="$(block U "$stage/outside")"

cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
case "${2:-}" in
  --daemon) exec node "$CHANGES_ENGINE_ENTRY" serve --daemon ;;
  --connect-only|--connect) exec node "$CHANGES_ENGINE_ENTRY" serve --connect-only ;;
  *) exec node "$CHANGES_ENGINE_ENTRY" "$@" ;;
esac
ENGINE
chmod 700 "$stage/engine"
"$stage/engine" serve --daemon > "$stage/owner.log" 2>&1 &
owner=$!
for _ in {1..60}; do [[ -S "$REX_EFFORT_STATE/serve.sock" ]] && break; kill -0 "$owner"; sleep 0.15; done
[[ -S "$REX_EFFORT_STATE/serve.sock" ]]
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in PATH REX_SERVER REX_CONFIG GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM JJ_CONFIG \
    REX_EFFORT_HOME REX_EFFORT_STATE REX_EFFORT_ENGINE_EXECUTABLE CHANGES_ENGINE_ENTRY; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export CHANGES_STAGE=%q CHANGES_EFFORT=%q CHANGES_OWNER=%q\n' "$stage" "$effort" "$owner"
  printf 'export CHANGES_BLOCKS=%q\n' "$a $b $c $j $e $s $u"
} > "$stage/env.sh"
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
