#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
output="$(mktemp -d)"
trap 'rm -rf -- "$output"' EXIT

export RUNE_CPU_FIRST=only
unset EFFORT_RUNE_ENGINE
if [[ ${RUNE_HEADLESS_BINARY+x} ]]; then
    if [[ "$RUNE_HEADLESS_BINARY" != /* || ! -f "$RUNE_HEADLESS_BINARY" || ! -x "$RUNE_HEADLESS_BINARY" ]]; then
        printf '%s\n' 'RUNE_HEADLESS_BINARY must be an absolute path to an executable local file.' >&2
        exit 2
    fi
    printf 'Headless smoke binary: %s\n' "$RUNE_HEADLESS_BINARY"
    run() { "$RUNE_HEADLESS_BINARY" --scale 1 --scene observed "$@"; }
else
    run() { cargo run --locked -- --scale 1 --scene observed "$@"; }
fi
run --tree "$output/initial.json"
run --script scripts/navigate-workers.json --at 0.8 --tree "$output/studio.json"
run --script scripts/navigate-workers.json --at 1.2 --tree "$output/local.json"
run --script scripts/navigate-workers.json --at 1.5 --tree "$output/menu.json"
run --script scripts/navigate-workers.json --at 2.0 --size 1280x800 --tree "$output/dock.json"
run --script scripts/navigate-workers.json --at 2.4 --tree "$output/sheet-inbox.json"
run --script scripts/navigate-workers.json --at 2.8 --tree "$output/sheet-bursts.json"
run --script scripts/navigate-workers.json --at 3.8 --tree "$output/sheet-local-bursts.json"
run --script scripts/dashboard.json --at 0.4 --size 1280x800 --tree "$output/dashboard.json"
run --script scripts/dashboard.json --at 1.0 --size 1280x800 --tree "$output/archive.json"
run --script scripts/settings-controls.json --at 0.8 --size 1280x800 --tree "$output/voice.json"
run --script scripts/settings-controls.json --at 1.4 --size 1280x800 --tree "$output/appearance.json"
run --script scripts/settings-controls.json --at 1.8 --size 1280x800 --tree "$output/notifications.json"
run --script scripts/settings-controls.json --at 2.4 --size 1280x800 --tree "$output/chat-width-options.json"
run --script scripts/settings-controls.json --at 2.8 --size 1280x800 --tree "$output/interface-font-size-options.json"
run --script scripts/settings-controls.json --at 3.3 --size 1280x800 --tree "$output/code-font-size-options.json"

python3 -I - "$output" <<'PY'
import json
import sys
from pathlib import Path


SCROLL_ACTIONS = {
    "scroll-into-view", "scroll-up", "scroll-down", "scroll-left",
    "scroll-right", "set-scroll-offset",
}
# Enabled controls must expose the actions needed to operate their Rune role.
TEXT_INPUT_ACTIONS = {"click", "focus", "set-value", "replace-selected-text", "set-text-selection"}
CONTROL_ACTIONS = {
    "button": {"click"},
    "list-box-option": {"click", "focus"},
    "menu-item": {"click", "focus"},
    "switch": {"click", "focus"},
    "tab": {"click", "focus"},
    # The sidebar rail: a window splitter, and its Reset sidebar width action.
    "splitter": {"focus", "increment", "decrement", "set-value", "custom-action"},
    "text-input": TEXT_INPUT_ACTIONS,
    "search-input": TEXT_INPUT_ACTIONS,
    "multiline-text-input": TEXT_INPUT_ACTIONS,
}
# Include Rune's other widget roles even when disabled and exposing no actions.
CONTROL_ROLES = CONTROL_ACTIONS.keys() | {
    "check-box", "combo-box", "default-button", "editable-combo-box", "link",
    "menu-item-check-box", "menu-item-radio", "menu-list-option", "password-input",
    "radio-button", "search-input", "slider", "spin-button", "tree-item",
}


def nodes(node):
    yield node
    for child in node.get("children", []):
        yield from nodes(child)


def rects(name):
    tree = json.loads((Path(sys.argv[1]) / name).read_text(encoding="utf-8"))
    return {e["key"]: e["rect"] for e in tree["elements"] if e.get("key")}


def states(node):
    return node.get("states", [])


def audit_control(snapshot, node, modal_anchor):
    key = node.get("key")
    role = node["role"]
    actions = set(node.get("actions", [])) - SCROLL_ACTIONS
    # A modal popup that takes focus itself when it opens (Settings) is a region, not a control.
    if role == "dialog" and actions <= {"focus"}:
        return False
    if role not in CONTROL_ROLES and not actions:
        return False

    context = f"{snapshot}: {role} {node.get('name')!r} (key {key!r})"
    for field in ("key", "name", "description"):
        value = node.get(field)
        assert isinstance(value, str) and value.strip(), f"{context}: missing {field}"
    if key == modal_anchor:
        # Rune leaves the popup's anchor in the tree but suppresses its actions.
        assert role == "button" and "expanded" in states(node) and not actions, context
    elif "disabled" in states(node):
        assert role in CONTROL_ROLES, context
        assert actions <= {"focus"}, f"{context}: disabled control exposes {sorted(actions)}"
    else:
        assert role in CONTROL_ACTIONS, f"{context}: add role/action expectations for {sorted(actions)}"
        missing = CONTROL_ACTIONS[role] - actions
        assert not missing, f"{context}: missing actions {sorted(missing)}, found {sorted(actions)}"
    return True


def read(name, *, modal_anchor=None):
    tree = json.loads((Path(sys.argv[1]) / name).read_text(encoding="utf-8"))
    by_key = {}
    count = 0
    for node in nodes(tree["accessibility"]):
        if "key" in node:
            key = node["key"]
            assert key not in by_key, (
                f"{name}: duplicate key {key!r} for {by_key[key].get('name')!r} and {node.get('name')!r}"
            )
            by_key[key] = node
        count += audit_control(name, node, modal_anchor)
    print(f"{name}: audited {count} controls")
    return by_key


def expect(tree, key, role, *expected_states):
    node = tree.get(key)
    assert node is not None, f"missing {key!r} ({role})"
    assert node["role"] == role and set(expected_states) <= set(states(node)), node
    return node


def opened(tree, host, other):
    expect(tree, f"worker:{host}:atlas:b", "list-box-option", "selected", "focused")
    assert "selected" not in states(tree[f"worker:{other}:atlas:b"])
    assert tree["conversation-subtitle"]["name"] == f"Atlas · {host}", tree["conversation-subtitle"]
    assert tree["conversation-status"]["name"] == "working"
    send = expect(tree, f"send:{host}:atlas:b", "button", "disabled")
    assert send["actions"] == ["focus"], send
    assert send["description"].startswith(f"Send the draft to Worker B in Atlas on host {host}."), send
    assert f"send:{other}:atlas:b" not in tree and f"transcript:{other}:atlas:b" not in tree
    lines = [n["name"] for n in nodes(tree[f"transcript:{host}:atlas:b"]) if n.get("key", "").startswith(f"message:{host}:atlas:b:")]
    return lines, expect(tree, f"composer:{host}:atlas:b", "multiline-text-input").get("value", "")


initial = read("initial.json")

# Native window controls live above the content viewport; the app header uses its own inset.
header = rects("initial.json")
assert header["sidebar-toggle"] == [10.0, 12.0, 28.0, 28.0], header["sidebar-toggle"]
assert header["wordmark"][0] == 50.0, header["wordmark"]
assert header["history-back"][0] >= header["wordmark"][0] + header["wordmark"][2]
assert header["history-forward"][0] >= header["history-back"][0] + header["history-back"][2]
assert header["history-forward"][0] + header["history-forward"][2] <= header["sidebar"][2]

namesakes = [n for n in initial.values() if n.get("name") == "Worker B" and n["role"] == "list-box-option"]
assert sorted(n["key"] for n in namesakes) == ["worker:local:atlas:b", "worker:studio:atlas:b"], namesakes
for row in namesakes:
    host = row["key"].split(":")[1]
    assert row["description"] == f"Open the conversation with Worker B (worker b) in Atlas on host {host}. Status: Working.", row
    assert "click" in row["actions"] and "focus" in row["actions"], row
assert initial["conversation-empty"]["name"] == "Select a session or worker in the sidebar."
assert initial["sidebar-list"]["role"] == "list-box" and initial["sidebar-list"]["name"] == "Sessions and workers", initial["sidebar-list"]
assert initial["row-menu:local:atlas"]["name"] == "Atlas: actions" and "row-menu:local:scratch" not in initial
assert "make-effort:local:scratch" in initial and "disabled" in states(initial["make-effort:local:scratch"])
expect(initial, "sidebar-search", "search-input")
expect(initial, "right-panel-toggle", "button", "disabled")
trigger = expect(initial, "row-menu:local:atlas", "button", "collapsed")
assert "expand" in trigger["actions"], trigger
session = expect(initial, "session:local:atlas", "list-box-option")
assert "context-menu" in session["actions"], session

# Focusing Studio's Worker B, below the list's end, reveals it inside the list's viewport.
_, top, _, height = rects("studio.json")["sidebar-list"]
_, y, _, h = rects("studio.json")["worker:studio:atlas:b"]
assert top <= y and y + h <= top + height, (y, top, height)

assert opened(read("studio.json"), "studio", "local") == (["Studio B started."], "")
assert opened(read("local.json"), "local", "studio") == (
    ["Local B started.", "Local B is still streaming."],
    "Local B's unsent draft.",
)

menu = read("menu.json", modal_anchor="row-menu:local:atlas")
expect(menu, "row-menu:local:atlas", "button", "expanded")
expect(menu, "row-menu-popup:local:atlas", "menu")
assert "row-menu-popup:studio:atlas" not in menu
for action, focus_actions in (("open-in-rex", []), ("sweep", ["focus"]), ("archive-effort", ["focus"])):
    item = expect(menu, f"{action}:local:atlas", "menu-item", "disabled")
    assert item.get("actions", []) == focus_actions, item
    assert "Atlas on host local" in item["description"], item
expect(menu, "sweep:local:atlas", "menu-item", "focused")

for snapshot, role, selected_tab in (
    ("dock.json", "complementary", "session"),
    ("sheet-inbox.json", "dialog", "inbox"),
    ("sheet-bursts.json", "dialog", "bursts"),
):
    panel = read(snapshot)
    inspector = expect(panel, "inspector:studio:atlas:b", role)
    assert "inspector:local:atlas:b" not in panel
    for tab in ("session", "inbox", "work", "blocks", "bursts"):
        state = "selected" if tab == selected_tab else "unselected"
        expect(panel, f"inspector-tab:{tab}", "tab", state)
    expect(panel, f"inspector-{selected_tab}", "tab-panel")
    toggle = expect(panel, "right-panel-toggle", "button", "checked")
    assert {"focus", "click"} <= set(toggle["actions"]), toggle
    assert any(n.get("key") == "right-panel-toggle" for n in nodes(inspector)) == (role == "dialog")
    if selected_tab == "inbox":
        for filter_id in ("read", "archive", "kind"):
            select = expect(panel, f"inbox-filter:{filter_id}", "button", "collapsed")
            assert {"focus", "click"} <= set(select["actions"]), select
        assert panel["inbox-empty"]["name"] == "No notifications yet.", panel["inbox-empty"]
    if selected_tab == "bursts":
        config = expect(panel, "burst-config:studio:atlas:b", "button", "expanded", "focused")
        assert {"focus", "click", "collapse"} <= set(config["actions"]), config
        assert "Worker B (worker b) in Atlas (session atlas) on host studio" in config["description"], config
        assert expect(panel, "burst:studio:atlas:b", "button")["current"] == "page"

local_bursts = read("sheet-local-bursts.json")
expect(local_bursts, "inspector:local:atlas:b", "dialog")
local_config = expect(local_bursts, "burst-config:local:atlas:b", "button")
assert "Worker B (worker b) in Atlas (session atlas) on host local" in local_config["description"], local_config
assert expect(local_bursts, "burst:local:atlas:b", "button")["current"] == "page"

# A session opens its dashboard: Atlas and Beacon share /r/app, each lane names its owners.
dash = read("dashboard.json")
for purpose in ("dashboard-sweep", "dashboard-retire", "dashboard-burst"):
    expect(dash, f"{purpose}:local:atlas", "button", "disabled")
expect(dash, "dashboard-more:local:atlas", "button", "collapsed")
lane = dash["checkout-lane:local:atlas:local%3A%2Fw%2Fhandover"]
assert lane["description"].endswith("Known to beacon; no burst of these efforts made it."), lane
assert "checkout-agent:local:beacon:api:local%3A%2Fw%2Fapi" in dash
assert "checkout-lane:local:atlas:local%3A%2Fw%2Fold-fix" not in dash, "a finished checkout is folded"

archive = read("archive.json")
confirm = expect(archive, "archive-confirm:local:atlas", "button", "disabled")
assert confirm["description"].startswith("Would send upkeep.apply for atlas on host local with the 1 resource"), confirm
kept = [n["name"] for k, n in archive.items() if k.startswith("archive-kept-item:local:atlas:")]
assert "Worktree old-fix (/w/old-fix)" in kept and not any("/w/handover" in k for k in kept), kept

# The fixture has no installed app's helper: Voice says so, and its controls are unavailable.
voice = read("voice.json")
expect(voice, "settings-section-voice", "button", "focused")
expect(voice, "voice-refresh", "button", "disabled")
expect(voice, "voice-model", "button", "disabled")
assert voice["voice-model-status"]["name"].startswith("Voice isn’t available in this client."), voice["voice-model-status"]

appearance = read("appearance.json")
advanced = expect(appearance, "appearance-advanced", "button", "expanded", "focused")
assert "collapse" in advanced["actions"], advanced
for font in ("interface", "code"):
    expect(appearance, f"appearance-{font}-font-family", "text-input")
expect(appearance, "appearance-font-smoothing", "switch")

notifications = read("notifications.json")
expect(notifications, "settings-section-notifications", "button", "focused")
for setting in ("enabled", "notifyAsk", "notifyDone", "notifyMerge"):
    expect(notifications, f"notifications-{setting}", "switch")
expect(notifications, "notifications-test", "button")

for picker, values, effect in (
    ("chat-width", ("comfortable", "wide", "full"), "chat width"),
    ("interface-font-size", map(str, range(12, 21)), "interface text size"),
    ("code-font-size", map(str, range(10, 19)), "text size of code blocks and tool output"),
):
    anchor = f"appearance-{picker}"
    options = read(f"{picker}-options.json", modal_anchor=anchor)
    expect(options, anchor, "button", "expanded")
    listbox = expect(options, f"{anchor}-options", "list-box")
    picked = {n["key"]: n for n in nodes(listbox) if n["role"] == "list-box-option"}
    assert set(picked) == {f"{anchor}-option:{value}" for value in values}, picked
    for option in picked.values():
        help_text = option["description"]
        assert effect in help_text and option["name"] in help_text, option
        assert "Saved on this device." in help_text, option

print("Headless smoke passed: host-qualified navigation, draft restoration and control metadata.")
PY
