#!/usr/bin/env bash
# Worker A: asks one question through the stage's engine, echoes the answer typed into its terminal,
# then reports done and stays alive. Run by Rex inside the stage's session.
set -uo pipefail
block="$REX_BLOCK" session="${REX_SESSION:-}"
source "$1/env.sh"
export REX_BLOCK="$block"; [[ -n "$session" ]] && export REX_SESSION="$session"
echo "Worker A ready."
sleep "${DOGFOOD_ASK_AFTER:-4}"
rex-effort ask "Which branch should the fix land on?" >/dev/null 2>>"$1/evidence/worker-a.log" || echo "ask failed"
echo "Asked: which branch should the fix land on?"
IFS= read -r line || exit 0
echo "ANSWER: $line"
echo "$(date -u +%FT%TZ) $line" >> "$1/evidence/worker-a-answers.log"
rex-effort "done" "Applied the answer." >/dev/null 2>>"$1/evidence/worker-a.log" || echo "done failed"
echo "Finished."
exec sleep 7200
