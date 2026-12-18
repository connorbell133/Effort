"""A read-only private inspector proof owner. It never connects to a Rex server."""
import json
import sys
from pathlib import Path

folder = Path(__file__).resolve().parent
board = json.loads((folder / "board.json").read_text())
session = json.loads((folder / "session.json").read_text())
if len(sys.argv) > 1:
    session["model"] = sys.argv[1]

def emit(payload):
    print(json.dumps(payload), flush=True)

emit({"version": 1, "link": "up", "engine": "typescript"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    params = request.get("params", {})
    match op:
        case "ping":
            result = {"runtime": "typescript", "protocol": {"version": 1, "operations": [
                "portfolio", "board", "transcript.slice", "transcript.session"
            ]}}
        case "portfolio":
            result = [{"name": board["name"], "effort": True, "live": True}]
        case "board" if params.get("effort") == board["name"]:
            result = board
        case "transcript.slice" if params.get("effort") == board["name"]:
            result = {"messages": []}
        case "transcript.session" if params == {"effort": board["name"], "block": "block:agent"}:
            result = session
        case "transcript.session" if params == {"effort": board["name"], "block": "block:shell"}:
            result = None
        case _:
            raise ValueError(f"unexpected proof request: {op}")
    emit({"version": 1, "id": request["id"], "result": result})
