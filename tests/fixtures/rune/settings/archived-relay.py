# A stand-in engine relay for Rune's Settings → Archived test: one host's portfolio and the blocks
# each effort closed, answered as the engine answers `archived` (engine/protocol/reads-archived-v1).
#
#   python3 archived-relay.py LOG HOST full|held|empty|none|report
#
# Both hosts list a live `Atlas`, so the two are namesakes, and their archives share a block ID.
# `full` gives local's Atlas two closed blocks (one with a report and PRs) and a closed `Beacon` one;
# `held` waits for LOG.release before answering an archive read, to test the loading state.
# `empty` lists the same efforts with nothing archived; `none` does not offer `archived` at all.
# A plain session, `scratch`, is never an effort and must never be asked. Every request is appended
# to LOG as "HOST OP PARAMS-JSON".
import json, sys, time
from pathlib import Path

log, host, mode = sys.argv[1], sys.argv[2], sys.argv[3]

HELPER = {
    "id": "block:helper", "name": "helper", "role": "agent", "profile": "ui",
    "task": "Port the archive page", "cwd": "/work/atlas", "transcript": "/t/helper.jsonl",
    "screen": None, "report": "/work/reports/helper.md", "branch": "helper",
    "prs": [
        {"repo": "o/atlas", "n": 12, "url": "https://github.com/o/atlas/pull/12", "state": "MERGED"},
        {"repo": "o/atlas", "n": 13, "url": "file:///etc/passwd", "state": "OPEN"},
        # The same number in another repository is another PR; the same PR twice is one link.
        {"repo": "o/beacon", "n": 12, "url": "https://github.com/o/beacon/pull/12", "state": "OPEN"},
        {"repo": "o/atlas", "n": 12, "url": "https://github.com/o/atlas/pull/12", "state": "MERGED"},
    ],
    "closed_at": "2026-12-13T10:00:00Z",
}
SHELL = {
    "id": "block:shell", "name": "shell", "role": "shell", "profile": None, "task": "",
    "cwd": "/work/atlas", "transcript": None, "screen": "/s/shell.txt", "report": None,
    "prs": [], "branch": None, "closed_at": "2026-12-12T21:05:00Z",
}
ARCHIVES = {
    ("local", "Atlas"): [HELPER, SHELL],
    ("local", "Beacon"): [dict(SHELL, id="block:old", name="old", closed_at="2026-12-01T08:30:00Z")],
    ("studio", "Atlas"): [dict(HELPER, profile=None, task="", report=None, prs=[HELPER["prs"][0]])],
}

def say(frame):
    print(json.dumps(frame), flush=True)

reads = ["portfolio", "board"] + ([] if mode == "none" else ["archived"]) + ([] if mode == "unsupported" else ["transcript.slice"])
if mode == "report":
    reads.append("archived.report")
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    with open(log, "a") as out:
        out.write(f"{host} {op} {json.dumps(params, sort_keys=True)}\n")
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "archiveTranscriptScope": True, "protocol": {"version": 1, "operations": reads, "audiences": ["app"]}}})
    elif op == "portfolio":
        rows = [{"name": "Atlas", "session": "Atlas lead", "effort": True, "live": True},
                {"name": "scratch", "session": "scratch", "effort": False, "live": True}]
        if host == "local":
            rows.append({"name": "Beacon", "session": "Beacon", "effort": True, "live": False})
        say({"version": 1, "id": request["id"], "result": rows})
    elif op == "board":
        revision = {"host": host, "epoch": "e", "sequence": 1, "observedAt": "2026-12-16T10:00:00Z"}
        say({"version": 1, "id": request["id"], "result": {"name": params["effort"], "host": host, "revision": revision, "blocks": []}})
    elif op == "archived" and mode != "none":
        if mode == "held":
            release = Path(log).with_suffix(".release")
            deadline = time.monotonic() + 20
            while not release.exists():
                if time.monotonic() >= deadline:
                    raise TimeoutError("archive test did not release the reply")
                time.sleep(0.01)
        blocks = [] if mode == "empty" else ARCHIVES.get((host, params["effort"]), [])
        if mode == "report" and params["effort"] == "Atlas":
            blocks = [dict(HELPER, report="/work/reports/helper.md")]
        if mode == "history-empty" and params["effort"] == "Atlas":
            blocks = [*blocks, dict(SHELL, id="block:missing", name="missing", screen=None)]
        say({"version": 1, "id": request["id"], "result": blocks})
    elif op == "archived.report" and mode == "report":
        assert params == {"effort": "Atlas", "block": "block:helper", "path": "/work/reports/helper.md"}
        release = Path(log).with_suffix(".report-release")
        deadline = time.monotonic() + 20
        while not release.exists():
            if time.monotonic() >= deadline:
                raise TimeoutError("report test did not release the reply")
            time.sleep(0.01)
        report = {"kind": "text", "path": "/work/reports/helper.md", "text": f"# {host} synthetic report\n\nFixture.\n\n```sh\nprintf fixture\n```", "truncated": False}
        say({"version": 1, "id": request["id"], "result": report})
    elif op == "transcript.slice" and mode != "unsupported":
        assert params["effort"] == "Atlas" and params["block"] == "block:helper"
        assert params["query"] == {"limit": 100}
        messages = [] if mode == "history-empty" else [{"id": "m", "role": "assistant", "text": f"{host} archived message"}]
        say({"version": 1, "id": request["id"], "result": {"messages": messages}})
    else:
        say({"version": 1, "id": request["id"], "code": "unsupported_operation", "error": f"{op} is not offered"})
