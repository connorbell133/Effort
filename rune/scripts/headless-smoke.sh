#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
output="$(mktemp -d)"
trap 'rm -rf -- "$output"' EXIT

export RUNE_CPU_FIRST=only
cargo run --locked -- --scale 1 --tree "$output/initial.json"
cargo run --locked -- --scale 1 --script scripts/open-build-details.json \
    --at 0.2 --tree "$output/replayed.json"

python3 -I - "$output/initial.json" "$output/replayed.json" <<'PY'
import json
import sys
from pathlib import Path


def read_elements(path):
    tree = json.loads(Path(path).read_text(encoding="utf-8"))
    return {element.get("key"): element for element in tree["elements"]}


initial, replayed = map(read_elements, sys.argv[1:])
assert initial["shell-title"]["text"] == "Effort", initial["shell-title"]
assert "build-details" not in initial, "Build details should start closed"
assert initial["build-details-button"]["expanded"] is False, initial["build-details-button"]
button = replayed["build-details-button"]
assert button["role"] == "button" and button["expanded"] is True, button
assert button["focused"] is True, button
assert button["focusVisible"] is True, button
assert replayed["build-details"]["text"].startswith("Rune development build "), replayed["build-details"]
print("Headless smoke passed: Tab focused Build details and Enter opened it.")
PY
