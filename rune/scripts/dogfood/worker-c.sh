#!/usr/bin/env bash
# Worker C: fails a few seconds in, as a crashed agent would.
echo "Worker C starting the build."
sleep 5
echo "error: build failed (exit 3)" >&2
exit 3
