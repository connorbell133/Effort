"""Private fixture for the picker. Only advertises and serves the selected owner's reads."""

import json
import sys

mode, fixture = sys.argv[1:]
operations = ["portfolio"]
if mode == "add-project-desktop":
    operations.append("desktop.folders")
    folder_operation = "desktop.folders"
    folders = json.loads(fixture)["studio"]
elif mode == "add-project-node":
    operations.append("project.folders")
    folder_operation = "project.folders"
    folders = json.loads(fixture)["local"]


def say(value):
    print(json.dumps(value), flush=True)


say({"version": 1, "engine": "typescript", "link": "down" if mode == "add-project-node" else "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    if op == "ping":
        result = {"runtime": "typescript", "protocol": {
            "version": 1, "audiences": ["app"], "operations": operations,
        }}
    elif op == "portfolio":
        result = []
    else:
        assert op in operations and op == folder_operation, request
        params = request["params"]
        assert params.keys() == {"path"}, params
        path = params["path"]
        result = folders["home" if path is None else path]
        if "error" in result:
            say({"version": 1, "id": request["id"], "code": "operation_failed", "error": "fixture denial"})
            continue
    say({"version": 1, "id": request["id"], "result": result})
