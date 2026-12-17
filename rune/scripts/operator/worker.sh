#!/usr/bin/env bash
# The disposable worker: asks through the stage's own engine, then waits for the answer typed
# into its terminal, echoes it, and asks again. Run by Rex inside the stage's session.
set -uo pipefail
block="$REX_BLOCK" session="${REX_SESSION:-}"
source "$1/env.sh"
# env.sh clears these for the clients; the worker asks as itself.
export REX_BLOCK="$block"; [[ -n "$session" ]] && export REX_SESSION="$session"
cli="$2"
echo "Worker ready."
sleep "${OPERATOR_RUNNING_SECS:-10}"
n=1
while true; do
  "$cli" ask "Question $n: which branch should the fix land on?" >/dev/null 2>>"$1/evidence/worker-ask.log" || echo "ask $n failed"
  echo "Asked question $n."
  IFS= read -r line || exit 0
  echo "ANSWER $n: $line"
  # An app's block.send does not resolve the ask; the worker's next signal does, as an agent's would.
  "$cli" done "Applied answer $n." >/dev/null 2>>"$1/evidence/worker-ask.log" || echo "done $n failed"
  # After the last answer it stays done (and alive) until the stage is cleaned up.
  if (( n >= ${OPERATOR_ANSWERS:-2} )); then echo "Finished."; exec sleep 900; fi
  n=$((n + 1))
  sleep "${OPERATOR_ANSWER_SECS:-12}"
done
