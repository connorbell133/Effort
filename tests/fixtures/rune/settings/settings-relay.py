# A stand-in engine relay for Rune's Settings test: one host's `Atlas` effort, its checkout cap and
# its project setup, answered as the engine answers them (engine/protocol/*settings*, *project-config*).
#
#   python3 settings-relay.py LOG HOST full|reads|bare
#
# `full` offers the settings writes and project.config.update; `reads` offers only the reads, as a
# host that takes no settings changes from this client; `bare` offers no `settings` read at all.
# The effort's own settings (Settings → Effort) differ by host, so a namesake never passes for another. Every request is appended to LOG as
# "HOST OP PARAMS-JSON". Another client's save is staged by writing LOG.HOST.elsewhere, a JSON object
# with "cap" and/or "name": the relay applies it and broadcasts effort.config_changed, as the engine
# does after any config write (serve.ts). A cap of "13" is refused, standing in for any engine refusal.
import json, os, sys, threading, time

log, host, mode = sys.argv[1], sys.argv[2], sys.argv[3]
elsewhere = f"{log}.{host}.elsewhere"
lock = threading.Lock()
store = {"cap": None, "name": "Atlas project", "revision": 1}
CAP = "burst.checkout_policy.max_checkouts"

def say(frame):
    with lock:
        print(json.dumps(frame), flush=True)

def answer(request, result):
    say({"version": 1, "id": request["id"], "result": result})

def refuse(request, error):
    say({"version": 1, "id": request["id"], "code": "operation_failed", "error": error})

def changed():
    say({"version": 1, "event": {"event": "effort.config_changed"}})

def own_rows():
    local = host == "local"
    return [
        {"area": "Effort", "key": "project", "value": "atlas", "source": "effort", "problem": ""},
        {"area": "Effort", "key": "interval", "value": 5 if local else 9, "source": "effort" if local else "global", "problem": ""},
        {"area": "Effort", "key": "notify_orchestrator", "value": local, "source": "built-in" if local else "effort", "problem": ""},
        {"area": "Effort", "key": "tickets", "value": [], "source": "built-in", "problem": ""},
        {"area": "Effort", "key": "merge_ready", "value": ["ready", "green"] if local else ["ready", "lint"], "source": "effort",
         "problem": "" if local else "no check named lint: never merge-ready"},
        {"area": "Effort", "key": "texts_greeting", "value": {"to": "orchestrator"}, "source": "", "problem": ""},
    ]

def rows(key=None):
    cap = store["cap"]
    return own_rows() + [
        {"area": "Checkout policy", "key": "burst.checkout_policy.mode", "value": "automatic", "source": "built-in", "problem": ""},
        {"area": "Checkout policy", "key": CAP, "value": cap, "source": "built-in" if cap is None else "effort", "problem": ""},
    ] if key is None else [r for r in rows() if r["key"] == key or r["key"].startswith(key + ".")]

def project():
    return {"key": f"{host}:/work/atlas", "host": host, "root": "/work/atlas", "name": store["name"],
            "folders": [{"path": "/work/atlas"}], "burst": {}, "linear_projects": [], "conflicts": [],
            "setup_revision": f"r{store['revision']}"}

def watch():
    while True:
        time.sleep(0.02)
        if not os.path.exists(elsewhere):
            continue
        with open(elsewhere) as f:
            change = json.load(f)
        os.remove(elsewhere)
        with lock:
            if "cap" in change:
                store["cap"] = change["cap"]
            if "name" in change:
                store["name"] = change["name"]
                store["revision"] += 1
        changed()

threading.Thread(target=watch, daemon=True).start()
reads = ["portfolio", "board", "project.config"] + ([] if mode == "bare" else ["settings"])
writes = ["settings.set", "settings.unset", "project.config.update"] if mode == "full" else []
say({"version": 1, "engine": "typescript", "link": "up"})
for line in sys.stdin:
    request = json.loads(line)
    op, params = request["op"], request.get("params", {})
    with open(log, "a") as out:
        out.write(f"{host} {op} {json.dumps(params, sort_keys=True)}\n")
    if op == "ping":
        say({"id": request["id"], "result": {"runtime": "typescript", "protocol": {"version": 1, "operations": reads + writes}}})
    elif op == "portfolio":
        # Another host names its Rex session apart from the effort, as `session` in the portfolio.
        row = {"name": "Atlas", "effort": True, "live": True}
        if host != "local":
            row["session"] = "Atlas lead"
        answer(request, [row])
    elif op == "board":
        revision = {"host": host, "epoch": "e", "sequence": 1, "observedAt": "2026-12-16T10:00:00Z"}
        answer(request, {"name": "Atlas", "host": host, "revision": revision, "blocks": []})
    elif op == "settings":
        answer(request, rows())
    elif op == "project.config":
        answer(request, project())
    elif op not in writes:
        refuse(request, f"{op} is not offered")
    elif op == "settings.set":
        if params["value"] == "13":
            refuse(request, f"{CAP}: 13 is refused by this host")
            continue
        store["cap"] = json.loads(params["value"])
        if params["value"] == "14":
            # As host-relay.mjs: saved, but its host's confirmation never came.
            say({"version": 1, "id": request["id"], "code": "unconfirmed", "error": "not confirmed"})
            continue
        if params["value"] == "15":
            # An older bridge: saved, but its lost reply comes back worded as a failure.
            refuse(request, "The host did not confirm this operation.")
            continue
        # As configEdits.ts: a write answers with the rows of its own key only.
        answer(request, rows(params["key"]))
        changed()
    elif op == "settings.unset":
        store["cap"] = None
        answer(request, rows(params["key"]))
        changed()
    elif op == "project.config.update":
        if params.get("setup_revision") not in (None, f"r{store['revision']}"):
            refuse(request, "This project's setup was saved somewhere else after you loaded it. Load it again before saving.")
            continue
        store["name"] = params["changes"]["name"]
        store["revision"] += 1
        answer(request, project())
        changed()
