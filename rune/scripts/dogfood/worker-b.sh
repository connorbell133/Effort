#!/usr/bin/env bash
# Worker B: keeps printing, so the terminal changes while clients look at it; logs any line typed to it.
n=0
while true; do
  n=$((n + 1))
  echo "Worker B tick $n $(date -u +%T)"
  if IFS= read -r -t 2 line; then echo "$(date -u +%FT%TZ) $line" >> "$1/evidence/worker-b-input.log"; echo "B got: $line"; fi
done
