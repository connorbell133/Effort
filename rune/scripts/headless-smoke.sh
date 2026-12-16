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


def keyed_nodes(node, key):
    if node.get("key") == key:
        yield node
    for child in node.get("children", []):
        yield from keyed_nodes(child, key)


def read_tree(path, expected_state):
    tree = json.loads(Path(path).read_text(encoding="utf-8"))
    buttons = list(keyed_nodes(tree["accessibility"], "build-details-button"))
    assert len(buttons) == 1, buttons
    button, = buttons
    assert button["role"] == "button" and button["name"] == "Build details", button
    assert button.get("description") == "Show or hide the Rune build version.", button
    assert "click" in button["actions"] and "focus" in button["actions"], button
    assert expected_state in button["states"], button
    return {element.get("key"): element for element in tree["elements"]}


initial = read_tree(sys.argv[1], "collapsed")
replayed = read_tree(sys.argv[2], "expanded")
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
