"""Read-only project attention owner with a namesake on a second connection."""
import json
import sys

host, fixture = sys.argv[1:]
assert host in ("local", "studio")
fixture = json.loads(fixture)
key = json.dumps(["local", fixture["root"]], separators=(",", ":"))
rows = [
    dict(row, host="local", name=row["name"].removesuffix("@" + host),
         effort=True, projectKey=key, projectName="Atlas")
    for row in fixture["rows"] if row["host"] == host
]


def say(value):
    print(json.dumps(value), flush=True)


say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    if op == "ping":
        result = {"runtime": "typescript", "protocol": {
            "version": 1, "audiences": ["app"], "operations": ["portfolio", "board"],
        }}
    elif op == "portfolio":
        result = rows
    else:
        assert op == "board", op
        effort = request["params"]["effort"]
        row = next(r for r in rows if r["name"] == effort)
        blocks = [{"id": item["block"], "name": item["title"], "state": "idle"}
                  for item in (row.get("inbox") or []) if item.get("block")]
        result = dict(row, blocks=list({block["id"]: block for block in blocks}.values()),
                      revision={"host": "local", "epoch": "attention-fixture", "sequence": 1,
                                "observedAt": fixture["at"]})
    say({"version": 1, "id": request["id"], "result": result})
