"""Disposable synthetic relay for the native favorites regression. No provider or network."""
import json
import sys
from pathlib import Path

host, log = sys.argv[1:]
log = Path(log)
favorites_file = log.with_suffix(".favorites.json")
refuse_file = log.with_suffix(".refuse")
missing_file = log.with_suffix(".missing")
harness = "codex" if host == "local" else "claude"
initial = ["claude/shared-two", "opencode/other"]
if host == "local":
    favorites_file.write_text(json.dumps(initial))


def answer(request, result):
    print(json.dumps({"version": 1, "id": request["id"], "result": result}), flush=True)


def settings():
    if missing_file.exists():
        return []
    return [{"key": "burst.model_favorites", "value": json.loads(favorites_file.read_text()),
             "area": "Burst", "source": "global", "problem": ""}]


print(json.dumps({"version": 1, "engine": "typescript", "link": "up"}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    with log.open("a") as stream:
        stream.write(json.dumps(request) + "\n")
    if op == "ping":
        # The peer advertises settings too, to prove the native picker uses only Local.
        answer(request, {"runtime": "typescript", "protocol": {"version": 1, "operations": [
            "portfolio", "board", "transcript.slice", "harness.commands", "harness.models",
            "settings.global", "settings.set", "block.send"]}})
    elif op == "portfolio":
        answer(request, [{"name": "Atlas", "effort": True, "live": True}])
    elif op == "board":
        answer(request, {"name": "Atlas", "host": "local", "revision": {
            "host": "local", "epoch": "fixture", "sequence": 1, "observedAt": "2026-12-16T10:00:00Z"},
            "blocks": [{"id": "block:a", "name": "Same", "state": "idle", "role": "agent",
                        "harness": harness, "transcript": "fixture"}]})
    elif op == "transcript.slice":
        answer(request, {"messages": []})
    elif op == "harness.commands":
        answer(request, [])
    elif op == "harness.models":
        answer(request, {"harness": harness, "models": [
            {"id": f"shared-{suffix}", "label": f"{host} {suffix.title()}", "description": "Private fixture"}
            for suffix in ("one", "two", "three")], "efforts": ["low", "high"],
            "effortLine": "/model {model} --reasoning={effort}" if host == "local" else "/effort {effort}",
            "fast": host == "studio", "current": {"model": "shared-one", "effort": "low", "fast": True if host == "studio" else None}})
    elif op == "settings.global":
        assert host == "local", "favorites read escaped Local owner"
        assert params == {}, params
        answer(request, settings())
    elif op == "settings.set":
        assert host == "local", "favorites write escaped Local owner"
        assert params["scope"] == {"kind": "global"} and params["key"] == "burst.model_favorites", params
        values = json.loads(params["value"])
        assert isinstance(values, list) and len(values) <= 200
        if refuse_file.exists():
            print(json.dumps({"version": 1, "id": request["id"], "code": "invalid_request", "error": "Fixture refusal"}), flush=True)
        else:
            favorites_file.write_text(json.dumps(values))
            print(json.dumps({"version": 1, "event": {"event": "effort.config_changed"}}), flush=True)
            answer(request, settings())
    elif op == "block.send":
        raise AssertionError("favorite controls must not send any worker command")
