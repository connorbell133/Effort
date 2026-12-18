"""Synthetic named owner for the live File integration tests. No files are read by either handler."""
import json
import sys
from pathlib import Path

host = sys.argv[1]
board = json.loads((Path(__file__).parent.parent / "inspector/board.json").read_text())
scope = {"effort": board["name"], "block": "block:agent"}
report = f"/synthetic/{host}/sample.md"

def emit(frame):
    print(json.dumps(frame), flush=True)

emit({"version": 1, "link": "up", "engine": "typescript"})
for line in sys.stdin:
    request = json.loads(line)
    params = request.get("params", {})
    op = request["op"]
    if op == "ping":
        operations = ["portfolio", "board", "transcript.slice"]
        if host != "local":
            operations.extend(["file.find", "file.read"])
        result = {"runtime": "typescript", "protocol": {"version": 1, "operations": operations}}
    elif op == "portfolio":
        result = [{"name": board["name"], "effort": True, "live": True}]
    elif op == "board" and params == {"effort": board["name"]}:
        result = board
    elif op == "transcript.slice" and params.get("effort") == board["name"]:
        result = {"messages": [{"id": "file-message", "role": "assistant",
                                "text": "Preview ./sample.md and ./unresolved.md."}]}
    elif op == "file.find" and host != "local":
        assert params == {**scope, "paths": ["./sample.md", "./unresolved.md"]}, params
        result = [report, None]
    elif op == "file.read" and host != "local":
        assert params == {**scope, "path": report}, params
        text = f"# {host} synthetic File\n\n" + "\n\n".join(f"### Synthetic paragraph {i}" for i in range(35))
        result = {"path": report, "text": text, "kind": "text", "truncated": False}
    else:
        raise ValueError(f"unexpected synthetic owner request: {op}")
    emit({"version": 1, "id": request["id"], "result": result})
