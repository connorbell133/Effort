"""Deterministic provisioning owner. No files, commands, network, or real sessions."""
import json
import sys

root, mode = sys.argv[1:]
key = json.dumps(["local", root], separators=(",", ":"))
ops = ["portfolio", "board", "call", "project.inspect", "effort.create", "effort.init",
       "project.lead.open", "provisioning.lookup", "settings.global", "harness.catalog"]
if mode == "add-no-lookup":
    ops.remove("provisioning.lookup")
rows = [
    {"name": "Atlas", "session": "Atlas", "effort": True, "live": True,
     "projectKey": key, "projectName": "Fixture project"},
    {"name": "Scratch", "session": "Scratch", "effort": False, "live": True},
]
receipts = {}
deferred = set()
stale_portfolio = None
adding = mode.startswith("add-")
checkout = root + "/nested" if adding else root


def say(value):
    print(json.dumps(value), flush=True)


say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op = request["op"]
    params = request.get("params", {})
    if op == "ping":
        result = {"runtime": "typescript", "protocol": {"version": 1, "audiences": ["app"], "operations": ops}}
    elif op == "portfolio":
        if stale_portfolio is not None:
            result, stale_portfolio = stale_portfolio, None
        else:
            result = rows
    elif op == "board":
        result = {"name": params["effort"], "host": "local", "revision": {
            "host": "local", "epoch": "fixture", "sequence": 1, "observedAt": "2026-12-17T00:00:00Z"
        }, "blocks": (
            [{"id": "block:fixture-lead", "name": "Team Lead", "state": "idle", "role": "orchestrator",
              "transcript": "/fixture/transcript"}]
            if adding and params["effort"] == "Atlas lead" else
            [{"id": "block:worker", "name": "Fixture worker", "role": "agent", "state": "idle"}]
            if mode == "choose-project" and params["effort"] == "Atlas" else []
        )}
    elif op == "project.inspect":
        assert mode != "add-no-lookup", "Add inspection without recovery"
        assert params == {"host": "local", "checkout": checkout}, params
        result = {"host": "local", "key": key, "name": "Fixture project", "root": root, "selected": checkout, "known": None}
        if mode == "add-ambiguous":
            result["root"] = root + "/different"
    elif op == "call":
        assert params == {"method": "session.list"}, params
        result = {"sessions": [{"session_id": "session:scratch-test", "label": "Scratch"}]}
    elif op == "settings.global":
        result = [
            {"key": "burst.agents.fixture-codex.kind", "value": "codex"},
            {"key": "burst.agents.fixture-codex.cmd", "value": "fixture-codex"},
            {"key": "burst.agents.fixture-codex.model", "value": "--model {model}"},
        ]
    elif op == "harness.catalog":
        assert params == {"kind": "codex"}, params
        result = {"models": [{"id": "fixture-model", "label": "Fixture model", "description": ""}],
                  "efforts": ["high"]}
    elif op in ("effort.create", "effort.init", "project.lead.open"):
        assert params["host"] == "local"
        assert params["requestId"] not in receipts, "unexpected retry"
        if op == "effort.init":
            assert params["session"] == "session:scratch-test", params
            if mode == "adopt-stale":
                assert not receipts, "registration was dispatched twice"
                stale_portfolio = rows.copy()
            name = "Scratch"
            rows = [row for row in rows if row["name"] != name]
        else:
            assert params["checkout"] == checkout and params["expectedProject"] == key, params
            if adding:
                assert mode != "add-ambiguous" and not receipts and op == "project.lead.open", "unexpected Add dispatch"
            if op == "effort.create" and mode == "uncertain":
                assert (params["agent"], params["model"], params["level"]) == ("fixture-codex", "fixture-model", "high"), params
            name = params["name"] if op == "effort.create" else "Atlas lead"
        rows.append({"name": name, "session": name, "effort": True, "live": True,
                     "projectName": "Fixture project", "projectKey": key,
                     "isProjectLead": op == "project.lead.open"})
        result = {"requestId": params["requestId"], "operation": op, "phase": "complete",
                  "effort": {"host": "local", "name": name, "session": name,
                             "path": root + "/fixture.json", "orchestrator": "block:fixture-lead" if adding else None}}
        receipts[params["requestId"]] = result
        if mode in ("uncertain", "add-uncertain"):
            deferred.add(params["requestId"])
            result = {"requestId": params["requestId"], "operation": op, "phase": "uncertain",
                      "message": "Synthetic missing confirmation"}
    elif op == "provisioning.lookup":
        assert params["requestId"] in deferred, params
        result = receipts[params["requestId"]]
    else:
        say({"version": 1, "id": request["id"], "code": "unsupported_operation"})
        continue
    say({"version": 1, "id": request["id"], "result": result})
