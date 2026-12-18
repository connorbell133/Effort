"""Synthetic private setup helper. Never executes gh or reads account data."""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys


folder = Path(__file__).parent
mode = (folder / "mode").read_text()
pids = folder / "pids.json"
requests = folder / "requests.jsonl"


def answer(value):
    print("@effort-setup " + json.dumps(value), flush=True)


def record(request):
    with requests.open("a") as output:
        output.write(json.dumps(request) + "\n")


def hold_child():
    # Simulates a command still running and holding the helper's output pipe.
    child = subprocess.Popen([sys.executable, "-c", "import signal; signal.pause()"])
    pids.write_text(json.dumps([os.getpid(), child.pid]))


def hold():
    signal.pause()


pids.write_text(json.dumps([os.getpid()]))
hello = json.loads(sys.stdin.readline())
record(hello)
if mode == "exit":
    sys.exit(0)
if mode == "hang-hello":
    hold_child()
    answer({"id": 0, "error": "unavailable"})
    hold()
answer({"id": hello["id"], "ok": {
    "protocol": 2 if mode == "incompatible" else 1,
    "ops": ["hello", "github", "harness", "harness-identity"] if mode in ("harness", "harness-identity") else ["hello", "github"],
}})
if mode == "incompatible":
    hold()
request = json.loads(sys.stdin.readline())
record(request)
hold_child()
if mode == "hang-read":
    answer({"id": hello["id"], "error": "unavailable"})
    hold()
if mode == "stale":
    answer({"id": request["id"] - 2, "ok": {
        "cli": {"state": "missing", "version": None},
        "authentication": "unknown",
    }})
    print("@effort-setup " + "PRIVATE_FIXTURE" * 1000, flush=True)
    print("PRIVATE_DIAGNOSTIC", flush=True)
if mode == "harness-identity":
    answer({"id": request["id"], "ok": {"kind": request["kind"], "commands": {"harness": "fixed settings"}}})
elif mode == "harness":
    answer({"id": request["id"], "ok": {
        "kind": request["kind"],
        "cli": {"state": "ready", "version": "v1.2.3"},
        "authentication": "unknown",
        "commands": {"harness": "fixed install", "authentication": "fixed auth", "skills": "fixed skills"},
    }})
else:
    answer({"id": request["id"], "ok": {
        "cli": {"state": "ready", "version": "v2.74.1"},
        "authentication": "ready",
    }})
hold()
