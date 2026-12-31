#!/usr/bin/env bash
# The EFT-368 dogfood and rollback stage: one private engine owner that the Rune preview, a disposable
# Electron and a browser all use. Its Rex server, Effort config, state, Git checkouts and owner are its
# own; the user's Rex sessions, ~/.rex-effort, daily Effort app and port 5199 are never read or touched.
#
#   scripts/dogfood/stage.sh /abs/Effort.app GATEWAY_PORT [/abs/OtherEffort.app]
#
# Effort.app is a freshly packaged desktop (never an installed one). The stage keeps two APFS clones of it:
# apps/Effort.app (Effort's identity, only run as Node for the engine, CLI and gateway) and
# electron/Effort EFT368.app (a test bundle ID, so the disposable window shares no macOS state with the
# daily app). OtherEffort.app is opened as that window instead, for a rollback to an older Effort while the newer
# engine keeps running. Workers: A asks a question and waits for its answer, B keeps printing, C fails (exits 3).
# A, B and C each have their own Git worktree of one repository. Prints the stage path; source env.sh.
set -euo pipefail
umask 077
src="${1:?Pass a freshly packaged Effort.app}"
port="${2:?Pass a leased gateway port}"
window="${3:-$src}"
[[ "$src" == /* && -d "$src/Contents" && "$window" == /* && "$port" =~ ^[0-9]+$ && "$port" != 5199 ]]
for given in "$src" "$window"; do
  [[ "$(plutil -extract CFBundleIdentifier raw -o - "$given/Contents/Info.plist")" == com.connorbell133.effort ]]
  case "$given" in /Applications/*|"$HOME"/Applications/*) echo "use a fresh build, never an installed app" >&2; exit 1 ;; esac
done
here="$(cd -- "$(dirname -- "$0")" && pwd)"
stage="$(cd "$(mktemp -d /tmp/eft368.XXXXXX)" && pwd -P)"
mkdir -p "$stage"/{config/efforts,state,rex-state,bin,evidence,apps,electron,rune-state,electron-profile}
: > "$stage/rex-init.lua"
effort="Dogfood-$(basename "$stage" | cut -d. -f2)"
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
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# Clones cost no space on APFS. The Electron copy gets a test bundle ID and a fresh ad hoc signature; its
# CFBundleName stays, because Electron finds its helper apps by that name.
cp -cR "$src" "$stage/apps/Effort.app"
eapp="$stage/electron/Effort EFT368.app"
cp -cR "$window" "$eapp"
plutil -replace CFBundleIdentifier -string com.connorbell133.effort.eft368 "$eapp/Contents/Info.plist"
codesign --force --sign - "$eapp" 2>/dev/null
codesign --verify "$eapp"
runtime="$stage/apps/Effort.app/Contents/MacOS/Effort"
res="$stage/apps/Effort.app/Contents/Resources"

repo="$stage/repo"
git init -q -b main "$repo"
printf 'export const greet = name => `Hello, ${name}`;\n' > "$repo/greet.js"
git -C "$repo" add -A && git -C "$repo" -c user.name=Proof -c user.email=proof@example.invalid commit -qm init
for w in a b c; do git -C "$repo" worktree add -q -b "worker-$w" "$stage/wt-$w"; done
printf 'export const greet = name => `Hello, ${name}!`;\n' > "$stage/wt-a/greet.js"
printf 'B was here\n' > "$stage/wt-b/notes.txt"

export REX_SERVER="unix://$stage/rex.sock" REX_CONFIG="$stage/rex-init.lua"
printf '#!/bin/sh\nREX_SERVER=%q exec %q "$@"\n' "$REX_SERVER" "$rex_bin" > "$stage/bin/rex"
# The packaged CLI, run by the packaged runtime, for the workers' ask and done.
printf '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec %q %q "$@"\n' "$runtime" "$res/bin/rex-effort" > "$stage/bin/rex-effort"
chmod 700 "$stage/bin/rex" "$stage/bin/rex-effort"
export PATH="$stage/bin:$PATH"
"$rex_bin" server run --listen "$REX_SERVER" --state-dir "$stage/rex-state" --restore=false \
  --config "$REX_CONFIG" > "$stage/rex.log" 2>&1 &
rex_pid=$!
for _ in {1..50}; do [[ -S "$stage/rex.sock" ]] && break; kill -0 "$rex_pid"; sleep 0.1; done
[[ -S "$stage/rex.sock" ]]

export REX_EFFORT_HOME="$stage/config" REX_EFFORT_STATE="$stage/state" REX_EFFORT_ENGINE_EXECUTABLE="$stage/engine"
export DOGFOOD_RUNTIME="$runtime" DOGFOOD_ENGINE="$res/bin/rex-effort-engine"
# Clients attach only (--connect-only): the owner is the stage's, restarted by restart-owner.sh.
cat > "$stage/engine" <<'ENGINE'
#!/usr/bin/env bash
set -euo pipefail
export ELECTRON_RUN_AS_NODE=1
case "${2:-}" in
  --daemon) exec "$DOGFOOD_RUNTIME" "$DOGFOOD_ENGINE" serve --daemon ;;
  --connect-only|--connect) exec "$DOGFOOD_RUNTIME" "$DOGFOOD_ENGINE" serve --connect-only ;;
  *) exec "$DOGFOOD_RUNTIME" "$DOGFOOD_ENGINE" "$@" ;;
esac
ENGINE
chmod 700 "$stage/engine"
sid="$(rex --autostart=false api call session.create "$(jq -nc --arg label "$effort" '{label:$label}')" | jq -er '.session_id')"
printf '{}\n' > "$stage/config/burst.json"
jq -n --arg label "$effort" --arg sid "$sid" \
  '{session:$label,session_id:$sid,orchestrator:null,recorder:null,roles:[{match:"^Worker ",role:"agent"}]}' \
  > "$stage/config/efforts/$effort.json"

cat > "$stage/start-owner.sh" <<OWNER
#!/usr/bin/env bash
# Starts the stage's owner in the background and waits for its socket; prints its PID.
set -euo pipefail
source $(printf %q "$stage/env.sh")
"\$REX_EFFORT_ENGINE_EXECUTABLE" serve --daemon >> "\$DOGFOOD_STAGE/owner.log" 2>&1 &
pid=\$!
for _ in {1..80}; do [[ -S "\$REX_EFFORT_STATE/serve.sock" ]] && lsof -t "\$REX_EFFORT_STATE/serve.sock" 2>/dev/null | grep -qx "\$pid" && break; kill -0 "\$pid"; sleep 0.15; done
lsof -t "\$REX_EFFORT_STATE/serve.sock" | grep -qx "\$pid"
echo "\$pid" > "\$DOGFOOD_STAGE/owner.pid"
echo "\$pid"
OWNER
chmod 700 "$stage/start-owner.sh"
{
  printf 'unset REX_BLOCK REX_SESSION REX_EFFORT_ENGINE_SOCKET REX_EFFORT_NODE ELECTRON_RUN_AS_NODE\n'
  for key in PATH REX_SERVER REX_CONFIG GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM REX_EFFORT_HOME REX_EFFORT_STATE \
    REX_EFFORT_ENGINE_EXECUTABLE DOGFOOD_RUNTIME DOGFOOD_ENGINE; do
    printf 'export %s=%q\n' "$key" "${!key}"
  done
  printf 'export DOGFOOD_STAGE=%q DOGFOOD_EFFORT=%q DOGFOOD_SESSION=%q DOGFOOD_GATEWAY_PORT=%q\n' "$stage" "$effort" "$sid" "$port"
  printf 'export DOGFOOD_ELECTRON=%q DOGFOOD_RES=%q\n' "$eapp" "$res"
} > "$stage/env.sh"
owner="$("$stage/start-owner.sh")"

block() { # name cwd script; a failed worker's terminal stays open, as a crashed agent's block does
  rex --autostart=false api call session.new_block "$(jq -nc --arg sid "$sid" --arg n "$1" --arg cwd "$2" --arg sh "$3" --arg stage "$stage" \
    '{session_id:$sid,flavor:"com.superlogical.terminal.shell",label:("Worker " + $n),
      options:{command:["/bin/bash",$sh,$stage],cwd:$cwd,login:false,interactive:false,exit:{on_completion:false}}}')" | jq -er '.block_id'
}
a="$(block A "$stage/wt-a" "$here/worker-a.sh")"
b="$(block B "$stage/wt-b" "$here/worker-b.sh")"
c="$(block C "$stage/wt-c" "$here/worker-c.sh")"
printf 'export DOGFOOD_BLOCKS=%q\n' "$a $b $c" >> "$stage/env.sh"

# The remote browser's endpoint: the packaged gateway on a leased port with a throwaway password.
openssl rand -hex 16 > "$stage/bridge-password"
REX_EFFORT_BRIDGE_PASSWORD="$(cat "$stage/bridge-password")" ELECTRON_RUN_AS_NODE=1 "$runtime" \
  "$res/node_modules/@effort/gateway/bin/rex-effort-gateway.mjs" --socket "$REX_EFFORT_STATE/serve.sock" \
  --web-root "$res/app/out/renderer" --port "$port" > "$stage/gateway.log" 2>&1 &
echo $! > "$stage/gateway.pid"

cat > "$stage/cleanup.sh" <<CLEANUP
#!/usr/bin/env bash
# Stops only this stage's gateway, session, owner and Rex server, by the IDs and PIDs it recorded.
stage=$(printf %q "$stage")
for f in gateway.pid owner.pid; do
  pid="\$(cat "\$stage/\$f" 2>/dev/null)"
  [[ "\$pid" =~ ^[0-9]+$ ]] && ps -o command= -p "\$pid" | grep -qF "\$stage/" && kill "\$pid"
done
REX_SERVER=$(printf %q "$REX_SERVER") $(printf %q "$rex_bin") --autostart=false session kill $(printf %q "$sid") >/dev/null 2>&1 || true
kill $rex_pid 2>/dev/null || true
true
CLEANUP
chmod 700 "$stage/cleanup.sh"
trap - EXIT
printf '%s\n' "$stage"
