"""Private fixture for the picker. Only advertises and serves the selected owner's reads."""

import json
import sys

mode, fixture = sys.argv[1:]
operations = ["portfolio"]
if mode == "add-project-desktop":
    operations.append("desktop.folders")
    folders = json.loads(fixture)["studio"]
elif mode == "add-project-node":
    operations.append("project.folders")


def say(value):
    print(json.dumps(value), flush=True)


say({"version": 1, "engine": "typescript", "link": "up"})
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
        assert op == "desktop.folders" and mode == "add-project-desktop", request
        params = request["params"]
        assert params.keys() == {"path"}, params
        path = params["path"]
        result = folders["home" if path is None else path]
    say({"version": 1, "id": request["id"], "result": result})
