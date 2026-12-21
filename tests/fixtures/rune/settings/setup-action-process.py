"""Synthetic private Setup action pipe. No account, settings or Terminal access."""
import json
import pathlib
import sys
import time

root = pathlib.Path(__file__).parent
ops = ["hello", "linear.status", "linear.save", "linear.remove", "linear.refresh", "terminal.preview", "terminal.open"]
saved = False
preview = None

def record(op):
    with (root / "calls.txt").open("a") as log:
        log.write(op + "\n")

def reply(id, **fields):
    print("@effort-setup-action " + json.dumps({"id": id, **fields}), flush=True)

for line in sys.stdin:
    frame = json.loads(line)
    if "cancel" in frame:
        preview = None
        continue
    id = frame["id"]
    op = frame["op"]
    record(op)
    if op == "hello":
        reply(id, ok={"protocol": 1, "ops": ops})
    elif op == "linear.status":
        if (root / "linear-unavailable").exists():
            while not (root / "linear-release").exists():
                time.sleep(.01)
            reply(id, ok={"state": "linear-status", "source": "unavailable", "identity": "unknown"})
        else:
            reply(id, ok={"state": "linear-status", "source": "saved" if saved else "none",
                          "identity": "ready" if saved else "optional"})
    elif op == "linear.save":
        candidate = sys.stdin.readline().rstrip("\n")
        if candidate != "fixture-credential-never-record":
            reply(id, error="identity-rejected")
        else:
            saved = True
            reply(id, ok={"state": "saved", "refreshPending": True})
    elif op == "linear.refresh":
        reply(id, ok={"state": "current"})
    elif op == "linear.remove":
        saved = False
        reply(id, ok={"state": "removed", "refreshPending": False})
    elif op == "terminal.preview":
        with (root / "terminal-actions.txt").open("a") as log:
            log.write(frame["action"] + "\n")
        if frame["action"] not in ("github-auth", "harness-auth", "skills"):
            reply(id, error="unsupported-action")
        else:
            preview = id
            reply(id, ok={"state": "preview-ready"})
    elif op == "terminal.open":
        if preview == frame["preview"]:
            preview = None
            reply(id, ok={"state": "opened"})
        else:
            reply(id, error="preview-required")
