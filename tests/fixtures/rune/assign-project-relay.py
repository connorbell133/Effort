"""Deterministic project-assignment owner. No files, commands, network, or real sessions."""
import json
import sys

host, mode = sys.argv[1:]
ATLAS, BEACON = (json.dumps(["local", "/fixture/" + name], separators=(",", ":")) for name in ("atlas", "beacon"))
SESSION, REVISION = "session:loose-test", "0123456789abcdef"
ops = ["portfolio", "board", "provisioning.lookup", "effort.project.inspect", "effort.project.assign"]
if mode == "old-engine":
    ops = ops[:3]
# The same effort and project names on every host: only the host tells them apart.
rows = [
    {"name": "Atlas", "session": "Atlas", "effort": True, "live": True, "projectKey": ATLAS, "projectName": "Fixture"},
    {"name": "Loose", "session": "Loose", "effort": True, "live": True},
]
projects = [{"key": ATLAS, "name": "Fixture", "root": "/fixture/atlas"},
            {"key": BEACON, "name": "Fixture", "root": "/fixture/beacon"}]
receipts = {}
stale_reads = 0
revision = REVISION


def say(value):
    print(json.dumps(value), flush=True)


say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    if op == "ping":
        result = {"runtime": "typescript", "protocol": {"version": 1, "audiences": ["app"], "operations": ops}}
    elif op == "portfolio":
        result = rows
        if stale_reads:
            stale_reads -= 1
            result = [{k: v for k, v in row.items() if row["name"] != "Loose" or not k.startswith("project")} for row in rows]
    elif op == "board":
        result = {"name": params["effort"], "host": "local", "revision": {
            "host": "local", "epoch": "fixture", "sequence": 1, "observedAt": "2026-12-17T00:00:00Z"}, "blocks": []}
    elif op == "effort.project.inspect":
        assert host == "local" and params == {"host": "local", "effort": "Loose"}, params
        result = {"host": "local", "effort": "Loose", "label": "Loose", "session": SESSION, "revision": revision,
                  "project": None, "projects": projects, "settings": ["burst.default"]}
        if mode == "recreated":
            result["problem"] = {"code": "session_changed", "message": "The effort's recorded Rex session is no longer running."}
    elif op == "effort.project.assign":
        request_id = params.pop("requestId")
        assert host == "local" and request_id not in receipts, "unexpected retry"
        assert params == {"host": "local", "effort": "Loose", "session": SESSION, "revision": revision, "project": BEACON}, params
        base = {"requestId": request_id, "operation": op}
        if mode == "conflict" and revision == REVISION:
            revision = "fedcba9876543210"
            message = "This effort changed after it was shown. Review it and choose the project again."
            result = receipts[request_id] = {**base, "phase": "failed", "message": message,
                                             "problem": {"code": "revision_conflict", "message": message}}
        elif mode == "missing":
            mode = "complete"
            result = {**base, "phase": "uncertain", "message": "Synthetic lost request"}
        else:
            rows[1].update(projectKey=BEACON, projectName="Fixture")
            stale_reads = 1
            result = receipts[request_id] = {**base, "phase": "complete", "effort": {
                "host": "local", "name": "Loose", "session": "Loose", "path": "/fixture/Loose.json",
                "project": {"key": ATLAS if mode == "wrong-project" else BEACON, "name": "Fixture"}}}
            if mode == "uncertain":
                result = {**base, "phase": "uncertain", "message": "Synthetic missing confirmation"}
    elif op == "provisioning.lookup":
        result = receipts.get(params["requestId"])
    else:
        say({"version": 1, "id": request["id"], "code": "unsupported_operation"})
        continue
    say({"version": 1, "id": request["id"], "result": result})
