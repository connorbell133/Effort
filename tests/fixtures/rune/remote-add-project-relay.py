"""Synthetic desktop owner for the Add Project UI acceptance test."""
import json
import sys

host, mode, log = sys.argv[1:]
root = "/fixture/Project"
path = root + "/nested"
key = json.dumps([host, root], separators=(",", ":"))
receipt = None
operations = ["portfolio", "board", "transcript.slice"]
if host != "local":
    operations += ["desktop.folders", "project.inspect", "project.lead.open"]
    if mode != "no-lookup":
        operations += ["provisioning.lookup"]


def say(frame):
    print(json.dumps(frame), flush=True)


def record(operation, params):
    with open(log, "a") as stream:
        stream.write(json.dumps([host, operation, params]) + "\n")


say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    operation = request["op"]
    params = request.get("params", {})
    if operation == "ping":
        result = {"runtime": "typescript", "protocol": {"version": 1, "audiences": ["app"], "operations": operations}}
        if host != "local" and mode != "raw":
            result["projectOwner"] = "8" * 64
    elif operation == "portfolio":
        result = [] if receipt is None else [{"name": "Fixture lead", "session": "Fixture lead", "effort": True, "live": True, "projectKey": key, "projectName": "Project", "isProjectLead": True}]
    elif operation == "board":
        result = {"host": "local", "name": params["effort"], "blocks": [{"id": "block:fixture-peer-lead", "name": "Team Lead", "role": "orchestrator", "state": "idle", "transcript": "/fixture/transcript"}] if receipt else []}
    elif operation == "transcript.slice":
        result = {"messages": []}
    elif operation == "desktop.folders" and host != "local":
        assert set(params) == {"path"}, params
        chosen = root if params["path"] is None else params["path"]
        assert chosen in (root, path), params
        result = {"home": root, "path": chosen, "parent": "/fixture" if chosen == root else root, "repo": chosen == root, "folders": [{"path": path, "name": "nested", "repo": False}] if chosen == root else []}
    elif operation == "project.inspect" and host != "local":
        assert mode not in ("raw", "no-lookup"), "unsupported owner must never inspect Add"
        assert params == {"host": host, "checkout": path}, params
        record(operation, params)
        result = {"host": host, "key": key, "name": "Project", "root": root, "selected": path, "known": None}
        if mode == "wrong-root":
            result["root"] = "/fixture/different"
        elif mode == "wrong-host":
            result["key"] = json.dumps(["local", root], separators=(",", ":"))
    elif operation == "project.lead.open" and host != "local":
        assert mode in ("uncertain", "late-switch") and receipt is None, "unexpected or repeated Add"
        assert params["host"] == host and params["checkout"] == path and params["expectedProject"] == key and isinstance(params["requestId"], str), params
        record(operation, params)
        receipt = {"requestId": params["requestId"], "operation": operation, "phase": "complete", "effort": {"host": host, "name": "Fixture lead", "session": "Fixture lead", "path": root + "/fixture.json", "orchestrator": "block:fixture-peer-lead"}}
        result = {"requestId": params["requestId"], "operation": operation, "phase": "uncertain", "message": "Synthetic lost confirmation"}
    elif operation == "provisioning.lookup" and host != "local":
        assert receipt and params == {"requestId": receipt["requestId"]}, params
        record(operation, params)
        result = receipt
    else:
        assert operation not in ("project.inspect", "project.lead.open", "provisioning.lookup"), "another owner received a project action"
        say({"version": 1, "id": request["id"], "code": "unsupported_operation"})
        continue
    say({"version": 1, "id": request["id"], "result": result})
