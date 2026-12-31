"""Synthetic project owner for Team Lead recovery. No commands, network, or real sessions.

Each request it accepts is appended to `log`, which also lets a later process for the same owner
answer for an earlier launch, as the engine's own receipts do. `plan` fixes every answer:
  rows          the portfolio before any launch
  launch        "uncertain" | "failed" | "exit" (the owner leaves without acknowledging)
  lookup        "complete" | "no_effort" (complete, naming no effort) | "missing" | "uncertain" |
                "in_progress" | "exit" | "error:CODE", or a list of these for successive lookups
  connections   offer hosts.connections.read: "ready" (none saved) | "hold" (never answered)
  owner         the authenticated peer owner a remote host reports
  catalog_exit  leave once, instead of answering the first harness.catalog
"""
import json
import os
import sys

host, log, plan = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
operations = ["portfolio", "board", "transcript.slice", "project.inspect", "project.lead.open",
              "provisioning.lookup", "settings.global", "harness.catalog", "effort.create"]
if host != "local":
    operations.append("desktop.folders")
if "connections" in plan:
    operations.append("hosts.connections.read")


def say(frame):
    print(json.dumps(frame), flush=True)


def records():
    if not os.path.exists(log):
        return []
    with open(log) as stream:
        return [json.loads(line) for line in stream]


def record(operation, params):
    with open(log, "a") as stream:
        stream.write(json.dumps([host, operation, params]) + "\n")


def lead_row(key):
    return {"name": "Fixture lead", "session": "Fixture lead", "effort": True, "live": True,
            "projectKey": key, "projectName": "Project", "isProjectLead": True}


confirmed = None
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    operation, params = request["op"], request.get("params", {})
    if operation == "ping":
        result = {"runtime": "typescript", "protocol": {
            "version": 1, "audiences": ["app"], "operations": operations}}
        if host != "local":
            result["projectOwner"] = plan["owner"]
    elif operation == "portfolio":
        result = plan["rows"] + ([lead_row(confirmed)] if confirmed else [])
    elif operation == "board":
        lead = params["effort"] == "Fixture lead"
        result = {"host": "local", "name": params["effort"], "blocks": [
            {"id": "block:lead" if lead else "block:worker", "name": "Team Lead" if lead else "Worker",
             "role": "orchestrator" if lead else "agent", "state": "idle",
             "transcript": "/fixture/transcript"}]}
    elif operation == "transcript.slice":
        result = {"messages": []}
    elif operation == "project.inspect":
        root = params["checkout"].removesuffix("/nested")
        result = {"host": host, "key": json.dumps([host, root], separators=(",", ":")),
                  "name": "Project", "root": root, "selected": params["checkout"], "known": None}
    elif operation in ("project.lead.open", "effort.create"):
        record(operation, params)
        if plan["launch"] == "exit":
            sys.exit()
        result = {"requestId": params["requestId"], "operation": operation,
                  "phase": plan["launch"], "message": "Synthetic launch outcome"}
    elif operation == "provisioning.lookup":
        earlier = sum(row[1] == operation for row in records())
        record(operation, params)
        lookup = plan["lookup"]
        if isinstance(lookup, list):
            lookup = lookup[min(earlier, len(lookup) - 1)]
        if lookup == "exit":
            sys.exit()
        if lookup.startswith("error:"):
            say({"version": 1, "id": request["id"], "code": lookup[6:], "error": "Synthetic refusal"})
            continue
        sent = [row for row in records()
                if row[1] == "project.lead.open" and row[2]["requestId"] == params["requestId"]]
        result = None
        if lookup == "complete" and sent:
            confirmed = sent[0][2]["expectedProject"]
            result = {"requestId": params["requestId"], "operation": "project.lead.open",
                      "phase": "complete", "effort": {
                          "host": host, "name": "Fixture lead", "session": "Fixture lead",
                          "path": "/fixture/lead.json", "orchestrator": "block:lead"}}
        elif lookup == "no_effort":
            result = {"requestId": params["requestId"], "operation": "project.lead.open",
                      "phase": "complete"}
        elif lookup in ("uncertain", "in_progress"):
            result = {"requestId": params["requestId"], "operation": "project.lead.open",
                      "phase": lookup, "message": "Synthetic " + lookup}
    elif operation == "hosts.connections.read":
        record(operation, params)
        if plan["connections"] == "hold":
            continue
        result = {"status": "ready", "ownerId": "00000000-0000-4000-8000-000000000001", "rows": []}
    elif operation == "settings.global":
        result = [{"key": "burst.agents.fixture-codex.kind", "value": "codex"},
                  {"key": "burst.agents.fixture-codex.cmd", "value": "fixture-codex"},
                  {"key": "burst.agents.fixture-codex.model", "value": "--model {model}"}]
    elif operation == "harness.catalog":
        if plan.get("catalog_exit") and not records():
            record(operation, params)
            sys.exit()
        result = {"models": [{"id": "fixture-model", "label": "Fixture model", "description": ""}],
                  "efforts": ["high"]}
    else:
        say({"version": 1, "id": request["id"], "code": "unsupported_operation"})
        continue
    say({"version": 1, "id": request["id"], "result": result})
