#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
output="$(mktemp -d)"
trap 'rm -rf -- "$output"' EXIT

export RUNE_CPU_FIRST=only
run() { cargo run --locked -- --scale 1 --scene observed "$@"; }
run --tree "$output/initial.json"
run --script scripts/navigate-workers.json --at 0.8 --tree "$output/studio.json"
run --script scripts/navigate-workers.json --at 1.2 --tree "$output/local.json"

python3 -I - "$output" <<'PY'
import json
import sys
from pathlib import Path


def nodes(node):
    yield node
    for child in node.get("children", []):
        yield from nodes(child)


def read(name):
    tree = json.loads((Path(sys.argv[1]) / name).read_text(encoding="utf-8"))
    by_key = {}
    for node in nodes(tree["accessibility"]):
        if "key" in node:
            assert node["key"] not in by_key, f"duplicate key {node['key']}"
            by_key[node["key"]] = node
    return by_key


def states(node):
    return node.get("states", [])


def opened(tree, host, other):
    row = tree[f"worker:{host}:atlas:b"]
    assert "selected" in states(row) and "focused" in states(row), row
    assert "selected" not in states(tree[f"worker:{other}:atlas:b"])
    assert tree["conversation-subtitle"]["name"] == f"Atlas · {host}", tree["conversation-subtitle"]
    assert tree["conversation-status"]["name"] == "working"
    send = tree[f"send:{host}:atlas:b"]
    assert send["role"] == "button" and "disabled" in states(send) and send["actions"] == ["focus"], send
    assert send["description"].startswith(f"Send the draft to Worker B in Atlas on host {host}."), send
    assert f"send:{other}:atlas:b" not in tree and f"transcript:{other}:atlas:b" not in tree
    return [line["name"] for line in tree[f"transcript:{host}:atlas:b"]["children"]], tree[f"composer:{host}:atlas:b"].get("value", "")


initial = read("initial.json")
namesakes = [n for n in initial.values() if n.get("name") == "Worker B" and n["role"] == "list-box-option"]
assert sorted(n["key"] for n in namesakes) == ["worker:local:atlas:b", "worker:studio:atlas:b"], namesakes
for row in namesakes:
    host = row["key"].split(":")[1]
    assert row["description"] == f"Open the conversation with Worker B (worker b) in Atlas on host {host}. Status: working.", row
    assert "click" in row["actions"] and "focus" in row["actions"], row
assert initial["conversation-empty"]["name"] == "Select a session or worker in the sidebar."

assert opened(read("studio.json"), "studio", "local") == (["Studio B started."], "")
assert opened(read("local.json"), "local", "studio") == (
    ["Local B started.", "Local B is still streaming."],
    "Local B's unsent draft.",
)
print("Headless smoke passed: keyboard opened each Worker B by host-qualified ID; the local draft and transcript came back.")
PY
