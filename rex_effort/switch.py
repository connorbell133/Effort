"""Switch a supervised agent, or replace a legacy direct-command block on its first switch."""
import datetime as dt
import fcntl
import json
import os
import time
import uuid
from pathlib import Path

from . import burst, codexserver, effort, gitinfo, rexapi, supervisor


def prepare(cfg, b, conf, agent, model, level, token, snapshot):
    sp = b.get("spawn") or {}
    path = sp.get("dir") or b["cwd"]
    profile = sp.get("profile")
    p = (burst.resolve(conf, profile, agent=agent, model=model, effort=level) if profile else
         {"agent": agent, "model": model, "effort": level})
    kind = burst.kind(conf, p)
    if not kind or agent not in conf["agents"]:
        raise SystemExit(f"unknown harness {agent!r}")
    h = conf["agents"][agent]
    texts = conf["texts"]
    root = Path(__file__).resolve().parents[1]
    state = Path(cfg["state"]).parent
    if b["role"] == "orchestrator" or cfg["orchestrator"] == b["name"]:
        effort.handoff(cfg, snapshot)
        first = burst.fill(texts["switch_orchestrator"], session=cfg["session"], checkout=path,
                           handoff=state / "handoff.md", skills=root / "skills")
    else:
        first = burst.fill(texts["switch_agent"], role=b["role"], name=b["name"], session=cfg["session"],
                           checkout=path, brief=sp.get("brief") or "-", report=sp.get("report") or "-",
                           branch=sp.get("branch") or gitinfo.branch(path) or "-",
                           prs=", ".join(pr["url"] for pr in b["prs"]) or "-")
    found = burst.skills(conf, p, path)
    skills = None
    if found and h.get("skills"):
        skills = burst.bundle(found, str(state / "skills" / token))
    elif found:
        first += "\n\n" + burst.fill(texts["skills_listed"], skills="\n".join(d + "/SKILL.md" for _, d in found))
    if kind == "claude" and h.get("plugin") and not p.get("plugin"):
        p["plugin"] = str(root)  # ensure the SessionStart hook can identify the trial before accepting it
    cmd = burst.command(conf, p, first, skills_dir=skills)
    thread, cmd = effort.server_start(conf, p, "claude", path, first, cmd)
    if kind == "codex" and not thread:
        raise SystemExit("Codex could not start a thread on its daemon; the current agent is still running")
    return kind, burst.model(conf, p)[0], thread, path, ["env", "REX_EFFORT_GENERATION=" + token, *cmd]


def started(cfg, bid, kind, dialogs, token):
    if not effort.settle(bid, dialogs, supervised=True):
        return False
    for _ in range(20):
        status = rexapi.call(bid, "program_status").get("records") or []
        if supervisor.running(bid) and any(effort.harness_of(r) == kind for r in status):
            if kind != "claude" or (effort.load_state(cfg)["starting"].get(token) or {}).get("transcript_path"):
                return True
        time.sleep(0.25)
    return False


def switch(cfg, sid, spec, agent, model=None, level=None, interrupt=False):
    os.makedirs(os.path.dirname(cfg["state"]), exist_ok=True)
    with open(cfg["state"] + ".switch.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("another harness switch is in progress")
        st = effort.load_state(cfg)
        b = effort.find(effort.blocks(cfg, sid), effort.successor(st, spec))
        require_idle(b, interrupt)
        bid = b["id"]
        supervised = supervisor.available(bid)
        if b["role"] not in ("orchestrator", "agent", "recorder") and not supervised:
            raise SystemExit(f"{b['name']} is not an agent block")
        conf = burst.load(cfg)
        if agent not in conf["agents"]:
            raise SystemExit(f"unknown harness {agent!r}")
        snapshot = effort.collect(cfg, dry=True, sid=sid)
        b = effort.find(snapshot["blocks"], bid)
        require_idle(b, interrupt)
        old_kind = (b.get("spawn") or {}).get("kind") or effort.harness_of(b)
        if old_kind == "codex" and bid not in st["transcripts"]:
            effort.record_rollouts(cfg, [b])
        if interrupt and b["state"] == "working":
            # The daemon can continue an old turn after its TUI exits. Interrupt through the exact TUI
            # even for legacy sessions with no recorded thread, and wait for it to acknowledge.
            rexapi.rex("send-key", "-s", sid, "-b", bid, "escape")
            for _ in range(30):
                _, current = rexapi.blocks(sid, only=bid)
                if current and current[0]["state"] in rexapi.WAITING:
                    break
                time.sleep(0.2)
            else:
                raise SystemExit("the current agent did not acknowledge the interrupt; switch stopped")
        token = uuid.uuid4().hex
        kind, model, thread, path, cmd = prepare(cfg, b, conf, agent, model, level, token, snapshot)
        dialogs = conf["agents"][agent].get("dialogs") or {}
        at = dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")

        def verify():
            return started(cfg, candidate, kind, dialogs, token)

        def commit(s):
            if candidate != bid:
                effort.move_agent(s, bid, candidate)
            if candidate in s["spawned"]:
                s["spawned"][candidate]["kind"] = kind
            rec = s["starting"].pop(token, None)
            effort.put_transcript(s, candidate, thread or rec or {"session_id": token}, kind)
            s["transcripts"][candidate].update(switch_at=at, switch_model=model)
            s.setdefault("generation", {})[candidate] = token

        candidate, swapped = bid, False
        try:
            effort.update_state(cfg, lambda s: s.setdefault("starting", {}).update({token: None}))
            if supervised:
                supervisor.replace(bid, cmd, verify, lambda: effort.update_state(cfg, commit), (cfg["state"], token))
            else:
                made = json.loads(rexapi.rex("window", "new", effort.SWITCH_WINDOW, "-s", sid, "-c", path,
                                             "--focus=false", "--json", "--", *supervisor.command(cmd)))
                candidate = made["block_ids"][0]
                if not verify():
                    raise RuntimeError(f"{agent} did not start in the replacement block")
                live = effort.find(effort.blocks(cfg, sid), bid)
                require_idle(live, interrupt)
                rexapi.api(sid, "session.set_block_label", block_id=candidate, label=live.get("label") or b["name"])
                if live["placed"]:
                    view = json.loads(rexapi.rex("session", "inspect", sid, "--json"))
                    win = next(w for w in view["windows"] if w["window_id"] == live["window"])
                    focused = win.get("focused_block_id") == bid and view.get("active_window_id") == live["window"]
                    zoomed = bid in (win.get("zoomed_block_id"), win.get("tiled_zoomed_block_id"))
                    rexapi.api(sid, "session.swap_blocks", block_id=bid, other_block_id=candidate)
                    swapped = True
                    if zoomed:
                        rexapi.api(sid, "session.zoom_block", window_id=live["window"], zoom=True)
                    elif focused:
                        rexapi.api(sid, "session.focus_block", block_id=candidate)
                else:
                    rexapi.api(sid, "session.detach_block", block_id=candidate)
                effort.update_state(cfg, commit)
        except BaseException:
            # A lost acknowledgement after persistence is a committed switch. The supervisor uses the same decision.
            if not supervised or effort.load_state(cfg).get("generation", {}).get(bid) != token:
                if thread:
                    codexserver.interrupt(thread["session_id"])
                if candidate != bid:
                    if swapped:
                        rexapi.api(sid, "session.swap_blocks", block_id=bid, other_block_id=candidate)
                    rexapi.rex("block", "close", "-s", sid, candidate)
                effort.update_state(cfg, lambda s: s.get("starting", {}).pop(token, None))
                raise
        try:
            effort.record(cfg, "switch", at=at, block=candidate, name=b["name"], **{"from": old_kind, "to": kind, "model": model})
        finally:
            if candidate != bid:
                rexapi.rex("block", "close", "-s", sid, bid)
        return candidate


def require_idle(block, interrupt):
    if block["state"] == "working" and not interrupt:
        raise SystemExit(f"{block['name']} is working; pass --interrupt to switch")
