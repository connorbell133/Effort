"""An effort: one Rex session, its config, the roles and folders of its terminals, and collect()."""
import datetime as dt
import fcntl
import glob
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from . import burst, codexserver, gitinfo, recorder, rexapi, supervisor, tickets
from .rexapi import WAITING

CONFIG_DIR = os.path.join(burst.HOME, "efforts")
STATE_DIR = os.path.expanduser(os.environ.get("REX_EFFORT_STATE") or "~/.local/state/rex-effort")
DEFAULTS = {
    "ticket": r"\b[A-Z][A-Z0-9]+-\d+\b",  # ticket ids in PR titles and branches
    "since_days": 14,
    "repos": [],                   # added to the repos of the agent blocks' working directories
    "orchestrator": None,          # label of the effort's one orchestrator block: stays placed, receives kickoffs and notices
    "ask_marker": "NEEDS YOU:",    # agents end with this line when they need a human
    "kickoff": "Work through {ticket} and all its subtickets.",
    "interval": 45,
    "folders": [],                 # optional [{"name", "match"}] overrides; default folder is the block's repo
    "tickets": [],                 # tickets this effort owns besides its bursts' (theirs count on their own)
    "tickets_dir": None,           # markdown briefs; Linear is used when LINEAR_API_KEY is set
    "recorder": None,              # see recorder.py
    "theme": "tokyo-night",
    "auto_detach": True,           # the engine detaches agent/service/recorder blocks that appear in windows of their own
    "agent_cmd": None,             # agent command for new, and for a burst whose profile names no agent
    "burst": {},                   # this effort's overrides of ~/.rex-effort/burst.json (agents, finish, profiles, default)
    "done_marker": "DONE:",        # agents end with this line when they are finished
    "notify_orchestrator": True,   # the engine types new DONE / NEEDS YOU lines into the first orchestrator
    "nudge_max": 3,                # times the engine tells an idle, unfinished burst what is left before it asks you
    "proof_marker": "user-attachments/assets",  # a PR comment is proof when it holds this and its first line names a commit
    "roles": [],                   # optional [{"match", "role"}] by block name, before the role is guessed from its process
    "role_folders": {"recorder": "Recorders", "service": "Services", "shell": "Shells"},  # folders for blocks that are not agents
    "merge_ready": ["ready", "green", "approved", "proof"],  # what makes an open PR merge-ready; also check_commands names
    "typing_marker": "^[❯›]\xa0?",  # how a harness's prompt line starts; the engine waits while typed, unsent text follows it
    "nudge_after": 60,             # seconds a burst must sit idle before it is nudged
    "pr_poll_seconds": 45,         # serve asks GitHub for the open PRs this often (the full list every 10 minutes); without
                                   # serve, Boards and the CLI reuse an answer this young (0: never)
    "board_window": False,         # `rex-effort new` also opens a Board window (serve is the engine either way)
    "dictation_vocabulary": [],    # words the Mac app's dictation should spell as written, besides the effort's own names
}


def is_config_path(spec):
    """spec names a config file, not an effort or session: a file, and spelled like a path (macOS paths are
    case-insensitive, so the effort Mac-app must not load a mac-app/ in the current directory)."""
    return os.path.isfile(spec) and (spec.endswith(".json") or "/" in spec)


def load(spec=""):
    """Config for an effort: a path, a name in ~/.rex-effort/efforts, or '' for the current Rex session."""
    path = None
    if spec and is_config_path(spec):
        path = spec
    elif spec and os.path.exists(os.path.join(CONFIG_DIR, f"{spec}.json")):
        path = os.path.join(CONFIG_DIR, f"{spec}.json")
    else:
        label = rexapi.session_label(rexapi.session_id(spec)) if (not spec or spec.startswith(("session:", "block:"))) else spec
        for p in glob.glob(os.path.join(CONFIG_DIR, "*.json")):
            if json.load(open(p)).get("session") == label:
                path = p
        if path is None:
            cfg = {**DEFAULTS, "session": label, "name": label}
            return _paths(cfg)
    raw = json.load(open(path))
    if "orchestrators" in raw:  # before 2026-12: a list; an effort has one orchestrator
        raw.setdefault("orchestrator", (raw.pop("orchestrators") or [None])[0])
    if "pr_cache_seconds" in raw:  # legacy setting: the PR cache's age is now the poll period
        raw.setdefault("pr_poll_seconds", raw.pop("pr_cache_seconds"))
    cfg = {**DEFAULTS, **raw, "_path": path}
    cfg.setdefault("name", os.path.splitext(os.path.basename(path))[0])
    return _paths(cfg)


def _paths(cfg):
    base = os.path.join(STATE_DIR, cfg["name"])
    cfg.setdefault("state", os.path.join(base, "state.json"))
    cfg.setdefault("archive", os.path.join(base, "archive"))
    return cfg


def init(session_label, name=None):
    """Write a starter config for a session; returns its path."""
    name = name or re.sub(r"[^A-Za-z0-9_.-]+", "-", session_label)
    path = os.path.join(CONFIG_DIR, f"{name}.json")
    if os.path.exists(path):
        raise SystemExit(f"{path} exists")
    os.makedirs(CONFIG_DIR, exist_ok=True)
    starter = {"session": session_label, "orchestrator": None, "tickets_dir": None, "recorder": None}
    with open(path, "w") as f:
        json.dump(starter, f, indent=2)
        f.write("\n")
    return path


def config_edit(path, key, value=None, unset=False, patch=False):
    # Separate CLI invocations can edit the same scope at once. Lock across the read and atomic replacement.
    with open(path + ".lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return _config_edit(path, key, value, unset, patch)


def _config_edit(path, key, value, unset, patch):
    """Set (or remove) one dotted key of a JSON config file; value is JSON, else a string. Removing one also removes the
    objects it leaves empty, so a reset leaves the file as it was. Returns a one-line summary."""
    with open(path) as f:
        data = json.load(f)
    *parents, last = key.split(".")
    node, chain = data, [data]
    for k in parents:
        if not isinstance(node.setdefault(k, {}), dict):
            raise SystemExit(f"{key}: {k} is not an object")
        node = node[k]
        chain.append(node)
    if unset:
        node.pop(last, None)
        for k, parent, child in zip(reversed(parents), reversed(chain[:-1]), reversed(chain[1:])):  # no {} left behind
            if child:
                break
            parent.pop(k)
    elif patch:
        try:
            fields = json.loads(value)
        except ValueError:
            raise SystemExit(f"{key}: expected a JSON object")
        if not isinstance(fields, dict) or not isinstance(node.get(last, {}), dict):
            raise SystemExit(f"{key}: expected an object")
        node[last] = {**node.get(last, {}), **fields}
    else:
        try:
            node[last] = json.loads(value)
        except ValueError:
            node[last] = value
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, path)
    return f"{path}: {key} removed" if unset else f"{path}: {key} = {json.dumps(node[last])}"


def load_state(cfg):
    try:
        st = json.load(open(cfg["state"]))
    except (OSError, ValueError):
        st = {}
    for k in ("requested", "compare", "answered", "done_seen", "pushed", "waited", "spawned", "holds", "nudged", "transcripts", "archived"):
        st.setdefault(k, {})
    st.setdefault("predecessors", {})
    st.setdefault("notes", [])
    return st


def save_state(cfg, st):
    os.makedirs(os.path.dirname(cfg["state"]), exist_ok=True)
    tmp = cfg["state"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(st, f, indent=1)
    os.replace(tmp, cfg["state"])


_STATE = threading.Lock()  # the Board's threads; flock below covers other processes (CLI, other Boards)


def update_state(cfg, fn):
    """Load state, let fn change it, save it when it did change, holding a lock across processes; returns fn's result.
    Never an unconditional rewrite: serve watches the file, and a write that changes nothing would wake it."""
    os.makedirs(os.path.dirname(cfg["state"]), exist_ok=True)
    with _STATE, open(cfg["state"] + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        st = load_state(cfg)
        before = json.dumps(st, sort_keys=True, default=str)
        out = fn(st)
        if json.dumps(st, sort_keys=True, default=str) != before:
            save_state(cfg, st)
        return out


def engine(cfg, who):
    """Become the effort's engine, the one process that acts for it (nudges, notifies, requests proofs, auto-detaches):
    a lock file held for as long as the returned file stays open. None when another process (serve or a Board) holds it.
    who ("serve" or "board") is written in it, for engine_of."""
    path = os.path.join(os.path.dirname(cfg["state"]), "engine.lock")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "a+")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        f.close()
        return None
    f.seek(0)
    f.truncate()
    f.write(f"{who} {os.getpid()}\n")
    f.flush()
    return f


def engine_of(cfg):
    """Who acts for the effort now: "serve", "board", or None (nobody: its DONE lines go unnoticed)."""
    path = os.path.join(os.path.dirname(cfg["state"]), "engine.lock")
    try:
        f = open(path)
    except OSError:
        return None
    with f:
        try:
            fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except OSError:
            f.seek(0)
            return (f.read().split() or ["serve"])[0]
        return None


def blocks(cfg, sid):
    """rexapi.blocks with this effort's markers, plus each block's role and folder."""
    _, bl = rexapi.blocks(sid, cfg["ask_marker"], cfg["done_marker"], cfg["typing_marker"])
    return roles(cfg, bl)


def roles(cfg, bl):
    """Each block's role and folder, in place; bl."""
    for b in bl:
        b["role"] = role(cfg, b)
        b["folder"] = b["folder"] or folder(cfg, b)
    return bl


def find(bl, name):
    """The one block a name, a block id, or its last 6+ characters picks; exits otherwise."""
    hits = [b for b in bl if name.lower() in (b["name"].lower(), b["id"]) or (len(name) >= 6 and b["id"].endswith(name))] \
        or [b for b in bl if name.lower() in b["name"].lower()]
    if len(hits) != 1:
        raise SystemExit(f"{len(hits)} blocks match {name!r}: " + ", ".join(b["name"] for b in hits or bl))
    return hits[0]


# ---------- roles and folders ----------

def role(cfg, b):
    if b["name"] == "Block" or (b["wlabel"] or "").startswith("Board"):
        return "cockpit"
    if cfg["orchestrator"] and b["name"] == cfg["orchestrator"] and b["app"]:
        return "orchestrator"  # an agent: a shell pane beside it takes the window's label too
    for r in cfg.get("roles") or []:
        if re.search(r["match"], b["name"], re.I):
            return r["role"]
    if recorder.is_recorder(cfg, b):
        return "recorder"
    if b["app"]:
        return "agent"
    if b["proc"] and b["proc"] not in ("zsh", "bash", "fish", "sh", "login"):
        return "service"
    return "shell"


def folder(cfg, b):
    for f in cfg["folders"]:
        if re.search(f["match"], b["name"], re.I):
            return f["name"]
    r = role(cfg, b)
    if r in cfg["role_folders"]:
        return cfg["role_folders"][r]
    main, _ = gitinfo.repo_of(b["cwd"])
    return os.path.basename(main) if main else "Other"


def detach(cfg):
    """Detach every agent, service and recorder block from its window into its folder (label prefix); still running."""
    sid = rexapi.session_id(cfg["session"])
    moved = []
    for b in blocks(cfg, sid):
        if not b["placed"] or b["wlabel"] == "Block" or b["role"] in ("cockpit", "orchestrator"):
            continue
        rexapi.detach(sid, b["id"], b["folder"], b["name"])
        moved.append(f"{b['folder']}/{b['name']}")
    return moved


SWITCH_WINDOW = "Harness switch"  # a replacement awaiting its predecessor's placement


def auto_detach(cfg, sid, bl, memo, now=None):
    """Detach agent, service and recorder blocks that appear in a window of their own after the engine started. A new
    block is watched for 10 minutes until it qualifies (an agent can sit at a trust prompt that long) and detached once;
    blocks that were there before the engine, or were handled once, are left alone so 'place' and the Block window keep
    working. memo {"known": ids or None (seeds it: nothing detached), "first": {id: first seen}} lives with the engine.
    Returns [(block, error or None)] for each block it tried."""
    now = time.time() if now is None else now
    if memo.get("known") is None:
        memo["known"] = {b["id"] for b in bl}
        return []
    if not cfg.get("auto_detach", True):
        return []
    out = []
    for b in bl:
        if b["id"] in memo["known"]:
            continue
        if (not b["placed"] or b.get("predecessor") or b["wlabel"] == SWITCH_WINDOW
                or now - memo["first"].setdefault(b["id"], now) > 600):
            memo["known"].add(b["id"])  # detached by someone else (spawn), or never became an agent/service
        elif (b["role"] in ("agent", "service", "recorder") and b["wlabel"] != "Block"
              and not (b["wlabel"] or "").startswith("Board")):
            memo["known"].add(b["id"])
            try:
                rexapi.detach(sid, b["id"], b["folder"], b["name"])
                b["placed"] = False
                out.append((b, None))
            except Exception as e:
                out.append((b, str(e)[:200]))
    return out


def place(cfg):
    sid = rexapi.session_id(cfg["session"])
    _, bl = rexapi.blocks(sid, cfg["ask_marker"], cfg["done_marker"], cfg["typing_marker"])
    back = [b["name"] for b in bl if not b["placed"]]
    for b in bl:
        if not b["placed"]:
            rexapi.to_own_tab(sid, b["id"], b["name"])
    return back


# ---------- collect ----------

def made_by(st, trees):
    """branch -> the burst (live or closed) that worked on it: its recorded branch, else its worktree's branch now."""
    at = {path: br for br, path in trees.items()}
    out = {}
    for k, r in [*st["archived"].items(), *st["spawned"].items()]:
        br = r.get("branch") or at.get(r.get("dir") or r.get("cwd") or "")
        if br and br not in ("main", "master"):
            out[br] = k
    return out


def effort_tickets(cfg, st, agent_blocks):
    """Tickets this effort works on: config `tickets`, and the ones its bursts (live or closed) are named for."""
    names = [b["name"] for b in agent_blocks] + [r.get("name") or "" for r in [*st["spawned"].values(), *st["archived"].values()]]
    return {t.upper() for t in cfg["tickets"]} | set(gitinfo.ticket_ids(cfg["ticket"], " ".join(names).upper()))


def owns(cfg, prs, branches, orch, tix):
    """Why each PR is this effort's (pr["via"]): its burst's branch, the orchestrator's, a ticket the effort works on, or
    None: a PR of yours in these repos that only names some ticket. Those show under Work, folded, never as MERGE."""
    for pr in prs:
        pr["via"] = ("orchestrator" if pr["branch"] in orch else "burst" if pr["branch"] in branches
                     else "ticket" if tix & set(pr["tickets"]) else None)


def block_of(pr, agent_blocks, trees, skip):
    path = trees.get(pr["branch"])
    for b in agent_blocks:
        if path and b["cwd"] == path:
            return b
    for b in agent_blocks:
        if any(t in b["name"].upper() for t in pr["tickets"]):
            return b
    hits = [b for b in agent_blocks if b["name"] not in skip and re.search(rf"(#|--pr ){pr['n']}\b", b["screen"])]
    return hits[0] if len(hits) == 1 else None


_CHECKED = {}  # (cmd, cwd, env) -> (when, met): the Board asks several times a refresh


def run_check(cmd, cwd, env, ttl=30):
    """A user's check command as (met, its last line of output): met when it exits 0 within 20 seconds. The answer
    is kept for ttl seconds."""
    key = (cmd, cwd, tuple(sorted(env.items())))
    if key in _CHECKED and time.time() - _CHECKED[key][0] < ttl:
        return _CHECKED[key][1]
    try:
        r = subprocess.run(cmd, shell=True, cwd=cwd, env={**os.environ, **env}, capture_output=True, text=True, timeout=20)
        out = (r.stdout + r.stderr).strip().splitlines()
        res = (r.returncode == 0, out[-1].strip()[:200] if out else "")
    except subprocess.TimeoutExpired:
        res = (False, "timed out after 20 seconds")
    except OSError as e:
        res = (False, str(e)[:200])
    _CHECKED[key] = (time.time(), res)
    return res


def _proof(pr):
    return pr.get("proof_ok") if pr.get("needs_proof") else pr["cell"].startswith("✓") or pr["cell"] == "n/a"


MERGE = {"ready": lambda pr: not pr["draft"], "green": lambda pr: pr["ci"] == "SUCCESS",
         "approved": lambda pr: pr["review"] == "APPROVED", "proof": _proof}


def merge_ready(pr, need=None, commands=None):
    """An open PR that meets every condition in need (config merge_ready): the built-ins above, or a check command
    run in the PR's worktree (unmet without one)."""
    def met(c):
        if c in MERGE:
            return MERGE[c](pr)
        tree = pr.get("worktree")
        return bool(tree and c in (commands or {}) and run_check(commands[c], tree, {"REX_EFFORT_PR": str(pr["n"]), "REX_EFFORT_DIR": tree})[0])
    return pr["state"] == "OPEN" and all(met(c) for c in (DEFAULTS["merge_ready"] if need is None else need))


def collect(cfg, dry=False, sid=None, bl=None, prs=None):
    """Everything the views show. Not dry (the engine): requests proofs, nudges and notifies. sid: the effort's session
    id when the caller has looked it up already; bl: its blocks (effort.blocks), when the caller holds them (serve's
    model); prs: what to call instead of gitinfo.prs, with its arguments (serve answers from its poller)."""
    sid = sid or rexapi.session_id(cfg["session"])
    st = load_state(cfg)
    bl = blocks(cfg, sid) if bl is None else bl
    agent_blocks = [b for b in bl if b["role"] in ("agent", "orchestrator")]
    recorders = [b for b in bl if b["role"] == "recorder"]
    checkouts = {gitinfo.repo_of(b["cwd"]) for b in bl} - {(None, None)}
    repos = set(cfg["repos"]) | {r for _, r in checkouts if r}
    rc = recorder.conf(cfg)
    if rc:
        repos |= set(rc["repos"])
    trees = {}
    for main, _ in checkouts:
        trees.update(gitinfo.worktrees(main))
    cwds = {b["cwd"] for b in agent_blocks}
    mine = {br for br, path in trees.items() if path in cwds}  # PRs from a block's own branch show without a ticket id
    orch = {br for br, path in trees.items() for b in agent_blocks if b["role"] == "orchestrator" and path == b["cwd"]}
    made = made_by(st, trees)  # branch -> id of the burst that made it, live or closed
    pc = {"dir": os.path.join(STATE_DIR, ".pr-cache"), "ttl": cfg["pr_poll_seconds"]}  # dotted: never an effort name
    tix = effort_tickets(cfg, st, agent_blocks)
    allprs = (prs or gitinfo.prs)(repos, cfg["ticket"], cfg["since_days"], (rc or cfg)["proof_marker"], mine | set(made), pc, tix)
    owns(cfg, allprs, mine | set(made), orch, tix)
    day = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=24)
    old, todo = 0, []
    lin = tickets.linear_states([t for p in allprs for t in p["tickets"]])
    for pr in sorted(allprs, key=lambda p: (p["state"] != "OPEN", p["tickets"])):
        pr["block"] = block_of(pr, agent_blocks, trees, {cfg["orchestrator"]}) if pr["via"] else None
        pr["from"] = made.get(pr["branch"])  # its burst's chat, archived when the block is gone
        pr["worktree"] = trees.get(pr["branch"])
        pr["recent"] = pr["state"] == "OPEN" or bool(pr["closed"] and pr["closed"] >= day)
        pr["linear"] = [lin[t] for t in pr["tickets"] if t in lin]
        pr["cell"], want = recorder.cell(rc, pr, st, recorders, st["compare"]) if rc else ("n/a", False)
        pr["proof_ok"] = bool(pr["rec"]) and not gitinfo.changed_since(pr, pr["rec"]["sha"], st["compare"])
        pr["needs_proof"] = bool(pr["block"] and "proof" in st["spawned"].get(pr["block"]["id"], {}).get("checks", []))
        if pr["needs_proof"] and not rc:
            pr["cell"] = f"✓ {pr['rec']['sha'][:7]}" if pr["proof_ok"] else "stale" if pr["rec"] else "none"
        old += not pr["recent"]
        if want and pr["via"] and pr["state"] == "OPEN" and not pr["draft"] and pr["ci"] == "SUCCESS" and pr["worktree"]:
            todo.append(pr)
    allprs.sort(key=lambda p: (p["state"] != "OPEN", p["tickets"]))
    sent, queued = [], []
    if rc and rc["auto"] and recorder.self_serve(rc) and todo:
        free = recorder.idle(recorders)
        for pr, r in zip(todo, free):
            sent.append((r["name"], recorder.request(rc, pr, r, st, dry)))
        queued = [pr["n"] for pr in todo[len(free):]]
    link(cfg, bl, allprs, trees)
    annotate(bl, st)
    signals(cfg, agent_blocks, st, write=not dry)
    conf = burst.load(cfg)
    asks, done = triage(cfg, agent_blocks, st, conf=conf)
    def keep(cur):  # only what collect owns, so a concurrent push or dismiss is not overwritten
        cur["compare"].update(st["compare"])  # keyed by immutable shas: kept on a dry run too
        if not dry:
            cur["requested"] = st["requested"]
    update_state(cfg, keep)
    if not dry:
        nudge(cfg, agent_blocks, conf)
        notify(cfg, agent_blocks)
    merged_today = [p for p in allprs if p["state"] == "MERGED" and p["closed"] and p["closed"] >= day]
    return {"cfg": cfg, "session": cfg["session"], "sid": sid, "at": dt.datetime.now(), "blocks": bl, "agent_blocks": agent_blocks,
            "recorders": recorders, "prs": allprs, "old": old, "todo": todo, "sent": sent, "queued": queued,
            "asks": asks, "done": done, "conf": conf,
            "merge": [p for p in allprs if p["via"] and merge_ready(p, cfg["merge_ready"], conf.get("check_commands"))], "merged_today": merged_today,
            "progress": tickets.progress(cfg["tickets_dir"], allprs), "compare": st["compare"],
            "requested": st["requested"], "linear": bool(os.environ.get("LINEAR_API_KEY")), "recorder": rc,
            "retire": retire_candidates(agent_blocks, allprs), "repos": sorted(repos), "dry": dry,
            "prs_stale": pc.get("stale"), "prs_at": pc.get("at", time.time() if repos else None), "engine": engine_of(cfg)}


def link(cfg, bl, allprs, trees):
    """Each terminal's PRs (the ones it owns, open first) and tickets (from those PRs, its name and its branch)."""
    branch = {path: br for br, path in trees.items()}
    for b in bl:
        mine = [p for p in allprs if p.get("block") is b]
        b["prs"] = [p for p in mine if p["state"] == "OPEN"] or mine
        found = gitinfo.ticket_ids(cfg["ticket"], f"{b['name']} {branch.get(b['cwd'], '')}".upper())
        b["tickets"] = sorted({t for p in b["prs"] for t in p["tickets"]} | set(found))


def patch_blocks(cfg, d, bl, st, write=False):
    """d (a collect) with new blocks from Rex, without asking git or GitHub again: what only collect computes (PRs,
    tickets, who shares a checkout) is carried over by block id. A status change costs this, not a collect; so does a
    new action (a signal). write: the engine's (signals)."""
    old = {b["id"]: b for b in d["blocks"]}
    byid = {b["id"]: b for b in bl}
    for b in bl:
        o = old.get(b["id"], {})
        b["prs"], b["tickets"], b["shared"] = o.get("prs", []), o.get("tickets", []), o.get("shared", [])
        b["top"] = o.get("top") if b["cwd"] == o.get("cwd") else gitinfo.toplevel(b["cwd"])
    annotate_state(bl, st)
    for pr in d["prs"]:
        if pr.get("block") and pr["block"]["id"] in byid:
            pr["block"] = byid[pr["block"]["id"]]
    d["blocks"] = bl
    d["agent_blocks"] = [b for b in bl if b["role"] in ("agent", "orchestrator")]
    d["recorders"] = [b for b in bl if b["role"] == "recorder"]
    signals(cfg, d["agent_blocks"], st, write)
    d["asks"], d["done"] = triage(cfg, d["agent_blocks"], st, conf=d.get("conf"))
    d["retire"] = retire_candidates(d["agent_blocks"], d["prs"])
    d["at"] = dt.datetime.now()
    return d


def retire_candidates(agent_blocks, allprs):
    owned = {}
    for pr in allprs:
        if pr.get("block"):
            owned.setdefault(pr["block"]["id"], []).append(pr)
    return [b for b in agent_blocks if b["role"] == "agent" and owned.get(b["id"]) and b["state"] != "working"
            and all(p["state"] in ("MERGED", "CLOSED") for p in owned[b["id"]])]


def save_screen(cfg, b):
    """A block's scrollback as a file in the effort's archive; its path, or None when Rex can't capture it."""
    os.makedirs(cfg["archive"], exist_ok=True)
    path = os.path.join(cfg["archive"], f"{re.sub(r'[^A-Za-z0-9_.-]+', '-', b['name'])}-{dt.datetime.now():%Y%m%d-%H%M%S}.txt")
    try:
        text = rexapi.rex("capture", "-b", b["id"], "--trim", "--unwrap")
    except RuntimeError:
        return None
    with open(path, "w") as f:
        f.write(text)
    return path


def archive_entry(b, st, screen=None, now=None):
    """What stays of a closed block (ArchivedBlock in mac-app/src/shared/effort.ts, less its id): who it was, where it
    worked, its chat (transcript, saved screen), report and PRs. b is a block from collect, or a burst's spawned record."""
    sp = st["spawned"].get(b["id"]) or b.get("spawn") or {}
    report = sp.get("report")
    transcript = st["transcripts"].get(b["id"], {})
    predecessor = st.get("predecessors", {}).get(b["id"])
    return {**({"predecessor": predecessor} if predecessor else {}),
            **{k: transcript[k] for k in ("switch_at", "switch_model") if k in transcript},
            "name": b.get("name") or sp.get("name") or b["id"][-8:], "role": b.get("role") or "agent", "profile": sp.get("profile"),
            "task": sp.get("task") or b.get("task") or "", "cwd": b.get("cwd") or sp.get("dir") or "",
            "transcript": transcript.get("transcript_path"), "screen": screen,
            "kind": transcript.get("kind"),  # whose format the transcript is in (None: Claude Code's)
            **({"previous": transcript["previous"]} if transcript.get("previous") else {}),
            "report": report if report and os.path.exists(report) else None,
            "prs": [{"repo": p["repo"], "n": p["n"], "url": p["url"], "state": p["state"].lower()} for p in b.get("prs") or []],
            "branch": sp.get("branch"), "closed_at": (now or dt.datetime.now(dt.timezone.utc)).isoformat()}


def archive(cfg, b, screen=None):
    update_state(cfg, lambda st: st["archived"].__setitem__(b["id"], archive_entry(b, st, screen)))


def archived(cfg, live_ids=None):
    """The effort's closed blocks, newest first (ArchivedBlock[]). live_ids: the session's block ids; a burst whose block
    is not among them was closed outside rex-effort (`rex block close`, the Rex app) and is listed too, until sweep files
    it for good. Read only: a Rex hiccup can not archive a live burst."""
    st = load_state(cfg)
    prior = set(st["predecessors"].values())
    out = [{"id": k, **v} for k, v in st["archived"].items() if k not in prior]
    for k, sp in st["spawned"].items() if live_ids is not None else ():
        if k not in live_ids and k not in st["archived"]:
            t = st["transcripts"].get(k, {}).get("transcript_path")  # last written: about when it stopped
            when = dt.datetime.fromtimestamp(os.path.getmtime(t), dt.timezone.utc) if t and os.path.exists(t) else rexapi.parse_ts(sp.get("at") or "")
            out.append({"id": k, **archive_entry({"id": k}, st, now=when)})
    return sorted(out, key=lambda a: a["closed_at"], reverse=True)


def retire(cfg, b):
    """Save a block's scrollback, close it, and keep it in the archive. Returns the scrollback's path."""
    path = save_screen(cfg, b)
    if b["placed"] and b["nblocks"] == 1:
        rexapi.rex("window", "close", b["window"])
    else:
        rexapi.rex("block", "close", b["id"])
    archive(cfg, b, path)
    return path


def close_effort(cfg, d, dry=True):
    """Close the whole effort, as lines (dry: what it would do, uncommitted work in burst worktrees named file by file):
    write the final handoff, save and archive every block. The caller kills the session after (end_session), so the
    lines are out before an orchestrator running this goes with it."""
    did = "would " if dry else ""
    st = load_state(cfg)
    keep = [b for b in d["blocks"] if b["role"] != "cockpit"]
    out = []
    warned = set()

    def warn_jj(path, name):
        top, git_dir = gitinfo.checkout_of(path)
        if not top or git_dir:
            return False
        if top not in warned:
            out.append(f"Live changes unchecked in jj workspace {name} ({top}).")
            warned.add(top)
        return True

    for b in keep:
        warn_jj(b.get("cwd"), b["name"])
    for sp in {s["dir"]: s for s in st["spawned"].values() if s.get("dir")}.values():
        if warn_jj(sp["dir"], sp["name"]):
            continue
        try:
            dirty = rexapi.run("git", "-C", sp["dir"], "status", "--porcelain").splitlines()
        except RuntimeError:  # gone, or not a checkout
            continue
        out += [f"uncommitted in {sp['name']} ({sp['dir']}): {line.strip()}" for line in dirty if line.strip()]
    out += [f"{did}close {b['name']} ({b['role']})" for b in keep]
    ids = {b["id"] for b in keep}
    gone = [k for k in st["spawned"] if k not in ids and k not in st.get("archived", {})]
    if gone:
        out.append(f"{did}file {len(gone)} burst{'s' * (len(gone) > 1)} whose block is already gone: "
                   + ", ".join(st["spawned"][k].get("name") or k[-8:] for k in gone))
    if d.get("sid"):
        out += [f"{did}write the final handoff", f"{did}kill the Rex session {cfg['session']}"]
    else:  # ended some other way (rex session kill, the Rex app): only the record is left to file
        out.append(f"{did}mark it archived (its Rex session is already gone)")
    if dry:
        return out
    if d.get("sid"):
        handoff(cfg, d)
    for b in keep:
        archive(cfg, b, save_screen(cfg, b))
    for k in gone:
        update_state(cfg, lambda cur, k=k: cur["archived"].setdefault(k, archive_entry({"id": k}, cur)))
    update_state(cfg, lambda st: st.__setitem__("closed", dt.datetime.now(dt.timezone.utc).isoformat()))
    return out


def end_session(d):
    if d.get("sid"):
        rexapi.rex("session", "kill", d["sid"])


def sweepable(in_pr, dirty, users):
    """Why a merged PR's worktree must stay, or None when removing it and its local branch loses nothing."""
    if users:
        return f"{', '.join(dict.fromkeys(users))} still works in it"
    if dirty:
        return "it has uncommitted changes"
    if not in_pr:
        return "its branch has commits that are not in the merged PR"
    return None


def within(path, tip, head):
    """Is the worktree's tip the PR's head or behind it? False too when the head was never fetched: it can't be told."""
    try:
        return tip == head or rexapi.run("git", "-C", path, "merge-base", "--is-ancestor", tip, head) == ""
    except RuntimeError:
        return False


def sweep(cfg, d, dry=True, skip=(), got=None):
    """Clear finished work, as lines of what was done (dry: would be done): retire the blocks whose PRs are all merged or
    closed, remove each merged PR's worktree and local branch when nothing is lost, forget bursts whose block is gone,
    and bring every checkout up to date. skip: block names, worktree paths and burst names to leave alone.
    got: a dict filled with what the recorded action says (retired, removed, kept, forgotten)."""
    did, out, skip = ("would " if dry else ""), [], set(skip)
    got = {} if got is None else got
    for k in ("retired", "removed", "kept", "forgotten"):
        got[k] = []
    retiring = [b for b in d["retire"] if b["name"] not in skip]
    gone = {b["id"] for b in retiring}
    for b in retiring:
        out.append(f"{did}retire {b['name']}" + ("" if dry else f" → {retire(cfg, b)}"))
        got["retired"].append({"block": b["id"], "name": b["name"]})
    live = [b for b in d["blocks"] if b["id"] not in gone]
    st = load_state(cfg)
    dirs = [b["cwd"] for b in d["blocks"]] + [s["dir"] for s in st["spawned"].values()]
    mains = {gitinfo.repo_of(x)[0] for x in dirs if not gitinfo.jj_only(x)} - {None}
    # Merged is final, so the Boards' PR cache is safe here: the preview and the run right after it ask GitHub once.
    pc = {"dir": os.path.join(STATE_DIR, ".pr-cache"), "ttl": cfg["pr_poll_seconds"]}

    def scan(main):  # the slow part (fetch, a GitHub search): every checkout at once
        repo, trees, failed = gitinfo.repo_of(main)[1], gitinfo.worktrees(main), None
        if not dry:
            try:
                rexapi.run("git", "-C", main, "fetch", "-q", "--prune")
            except Exception as e:
                failed = f"{main}: fetch failed: {str(e).strip()[-120:]}"
        # asked again with every worktree's branch: a PR whose block is gone and whose title names no ticket is not in d["prs"]
        merged = [p for p in gitinfo.prs({repo}, cfg["ticket"], cfg["since_days"], None, set(trees), pc) if p["state"] == "MERGED"] if repo else []
        return main, trees, failed, merged

    for main, trees, failed, merged in rexapi.pmap(scan, sorted(main for main in mains if not gitinfo.jj_only(main))):
        if failed:
            out.append(failed)
        by_branch = {}  # a branch reused for several PRs: one line, judged against all of them
        for p in merged:
            by_branch.setdefault(p["branch"], []).append(p)
        for branch, prs in by_branch.items():
            path, pr = trees.get(branch), max(prs, key=lambda p: p["n"])
            if not path or path == main or path in skip:
                continue
            if os.path.isdir(os.path.join(path, ".jj")) or gitinfo.jj_only(path):
                out.append(f"kept {path}: it belongs to a jj workspace")
                got["kept"].append({"path": path, "reason": "it belongs to a jj workspace"})
                continue
            users = [b["name"] for b in live if b["cwd"] and (b["cwd"] + "/").startswith(path + "/")]
            tip = rexapi.run("git", "-C", path, "rev-parse", "HEAD").strip()
            why = sweepable(any(within(path, tip, p["head"]) for p in prs),
                            rexapi.run("git", "-C", path, "status", "--porcelain").strip(), users)
            if why:
                out.append(f"kept {path}: {why}")
                got["kept"].append({"path": path, "reason": why})
                continue
            if not dry:  # no --force: git refuses too if anything changed since the checks above
                rexapi.run("git", "-C", main, "worktree", "remove", path)
                rexapi.run("git", "-C", main, "branch", "-D", pr["branch"])
            out.append(f"{did}remove {path} and branch {pr['branch']} (#{pr['n']} merged)")
            got["removed"].append({"path": path, "branch": pr["branch"], "pr": pr["n"]})
        if dry:
            continue
        try:
            head = rexapi.run("git", "-C", main, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").strip().split("/", 1)[1]
        except Exception:
            head = None
        if head and gitinfo.branch(main) == head:
            try:
                rexapi.run("git", "-C", main, "pull", "-q", "--ff-only")
                out.append(f"{main}: {head} is up to date")
            except Exception as e:
                out.append(f"{main}: pull failed: {str(e).strip()[-120:]}")
        else:
            out.append(f"{main}: on {gitinfo.branch(main) or 'no branch'}, fetched only")
    ids = {b["id"] for b in live}
    stale = [k for k in st["spawned"] if k not in ids and st["spawned"][k].get("name") not in skip]
    if stale and not dry:
        def forget(cur):  # kept in the archive first: its chat stays readable
            for i in stale:
                sp = cur["spawned"][i]
                cur["archived"].setdefault(i, archive_entry({"id": i, "name": sp.get("name"), "cwd": sp.get("dir")}, cur))
            for k in ("spawned", "holds", "nudged", "transcripts"):
                for i in stale:
                    cur[k].pop(i, None)
        update_state(cfg, forget)
    got["forgotten"] = [{"block": k, "name": st["spawned"][k].get("name") or k[-8:]} for k in stale]
    if stale:
        out.append(f"{did}forget {len(stale)} finished burst{'s' * (len(stale) > 1)}: " + ", ".join(st["spawned"][k]["name"] for k in stale))
    return out


def diagnose(cfg, labels, bl, st, setting_rows, efforts, engine="serve"):
    """Problems as lines, pure: what doctor reports from what it gathered. engine: engine_of(cfg)."""
    out = [f"setting {r['key']}: {r['problem']}" for r in setting_rows if r["problem"]]
    if cfg["session"] not in labels:
        if st.get("closed"):
            return out
        return out + [f"no Rex session named {cfg['session']!r}: rex-effort new, or fix \"session\" in {cfg.get('_path')}"]
    if engine is None and "_path" in cfg:
        out.append("nothing acts for this effort (no rex-effort serve, no Board): DONE lines go unnoticed and nothing is "
                   "nudged; start the Mac app, run rex-effort serve --install, or rex-effort open")
    if cfg.get("board_window") and not any(b["role"] == "cockpit" for b in bl):
        out.append("no Board window: rex-effort open")
    if not any(b["role"] == "orchestrator" for b in bl):
        out.append(f"no orchestrator block labeled {cfg['orchestrator']}" if cfg["orchestrator"]
                   else "no orchestrator configured: rex-effort config set orchestrator Orchestrator")
    ids = {b["id"] for b in bl}
    gone = [s["name"] for k, s in st["spawned"].items() if k not in ids and k not in st.get("archived", {})]  # retired: archived, not lost
    if gone:
        out.append(f"{len(gone)} burst{'s' * (len(gone) > 1)} in state with no block ({', '.join(gone)}): rex-effort sweep --yes")
    for k in st["holds"]:
        if k not in ids and k not in st["spawned"]:
            out.append(f"holds for a block that is gone ({k[-8:]}): rex-effort sweep --yes")
            break
    for name, session in efforts:
        if session not in labels:
            out.append(f"effort {name}: its session {session!r} is gone; remove {name}.json if the effort is over")
    return out


def doctor(cfg, live=None, bl=None, others=True):
    """What is broken in this effort and (others) the efforts around it, as lines. live: the Rex session labels and
    bl: the effort's blocks, when the caller has them already."""
    live = {s["label"] for s in rexapi.sessions()} if live is None else live
    standing = burst.load({})["standing"]["session"]
    if cfg["session"] == standing and standing not in live:
        return []  # made again, with its Board, by the next burst outside an effort
    labels = live | {standing}
    if bl is None:
        bl = blocks(cfg, rexapi.session_id(cfg["session"])) if cfg["session"] in live else []
    efforts = []
    for path in sorted(glob.glob(os.path.join(CONFIG_DIR, "*.json")) if others else []):
        try:
            other = json.load(open(path))
        except ValueError:
            efforts.append((os.path.basename(path), "?unreadable"))
            continue
        if path != cfg.get("_path") and not load_state(load(path)).get("closed"):
            efforts.append((os.path.basename(path)[:-5], other.get("session", "")))
    return diagnose(cfg, labels, bl, load_state(cfg), settings(cfg), efforts, engine_of(cfg))


def answer(cfg, b, text):
    rexapi.type_into(b["id"], text, b.get("app"))
    update_state(cfg, lambda st: st["answered"].__setitem__(b["id"], (b.get("signal") or {}).get("at") or b["question"]))


def orchestrator(agent_blocks):
    """The effort's one orchestrator block, or None."""
    return next((b for b in agent_blocks if b["role"] == "orchestrator"), None)


def kickoff_text(cfg, agent_blocks, text):
    """Type any message into the orchestrator; returns its label."""
    orch = orchestrator(agent_blocks)
    if not orch:
        raise RuntimeError("no orchestrator block: set 'orchestrator' in the effort config")
    rexapi.type_into(orch["id"], text, orch.get("app"))
    return orch["name"]


def kickoff(cfg, sid, agent_blocks, ticket):
    return kickoff_text(cfg, agent_blocks, cfg["kickoff"].format(ticket=ticket))


# ---------- spawned blocks, holds, DONE, handoff ----------

def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def first_heading(text):
    m = re.search(r"^#+\s*(.+)", text, re.M)
    return m.group(1).strip() if m else ""


def sharers(top, bl, me=None):
    """Agent and orchestrator blocks whose working directory is in the checkout `top`."""
    return [b for b in bl if top and b["id"] != me and b["role"] in ("agent", "orchestrator") and b.get("top") == top]


def held(b):
    """Compact 'what this block holds': listening ports, then declared holds."""
    return " ".join([f":{p}" for p in b.get("ports", [])] + b.get("holds", []))


def annotate_state(bl, st):
    """What burst and hold recorded: brief/report, task, declared holds."""
    for b in bl:
        sp = st["spawned"].get(b["id"], {})
        b["predecessor"] = st.get("predecessors", {}).get(b["id"])
        b["spawn"], b["task"], b["holds"] = sp, sp.get("task", ""), st["holds"].get(b["id"], [])


def annotate(bl, st):
    """annotate_state plus each block's checkout and who else works in it."""
    annotate_state(bl, st)
    for b in bl:
        b["top"] = gitinfo.toplevel(b["cwd"])
    for b in bl:
        b["shared"] = [o["name"] for o in sharers(b["top"], bl, b["id"])] if b["role"] in ("agent", "orchestrator") else []


SIGNALS = ("done", "ask")  # what an agent says with `rex-effort done` / `rex-effort ask` (README: Signals)


def seen(value, sig):
    """A state value (pushed, done_seen, answered) is about this signal: its time, or for one read off a screen its
    text (what those keys held before signals were recorded, and the only stable key of one not recorded yet)."""
    return bool(value and sig) and (value == sig["at"] or (bool(sig.get("via")) and value == sig["text"]))


def signals(cfg, agent_blocks, st, write=False, log=None):
    """Each agent block's DONE / NEEDS YOU from the action log: b["signal"] (the record), and b["done"] or b["ask"] (its
    text) while it stands. A block's signal is its last `done` / `ask` record; it stops standing when a later `send` went to
    the block, when the block works again after the engine saw it wait on it (st["waited"]), or for one read
    off a screen when that screen no longer shows the ask open. A Board dismiss (done_seen / answered) only takes it out
    of the inbox (triage).
    st["waited"] {block: {at, over}} is the engine's (write): at, once the block went idle after the signal (Rex's since);
    over, once it was working after that.
    Fallback: a block that never ran the command has its printed marker (rexapi's screen_done / screen_ask) taken as a
    signal with via "screen", once per text. write (the engine): that is recorded in the log, and said on stderr; else it
    stands for this view only."""
    log = actions(cfg, n=None) if log is None else log
    marks = {}
    for b in agent_blocks:
        if b["role"] != "agent":
            continue
        mine = [a for a in log if a.get("by") == b["id"] and a["action"] in SIGNALS and isinstance(a.get("text"), str)]
        for kind in SIGNALS:
            text = b.get(f"screen_{kind}")
            if not text or any(a["action"] == kind and not a.get("via") for a in mine):
                continue  # it runs the command: its screen is not read
            last = next((a for a in reversed(mine) if a["action"] == kind), None)
            if last and last["text"] == text:
                continue
            fields = {"block": b["id"], "name": b["name"], "text": text, "via": "screen"}
            if kind == "done":
                identity = json.dumps([last["at"] if last else None, text], ensure_ascii=False, separators=(",", ":"))
                fields["generation"] = hashlib.sha256(identity.encode()).hexdigest()
            if write:
                print(f"rex-effort: {b['name']} printed {cfg[kind + '_marker']} instead of running `rex-effort {kind}`: "
                      f"recorded from its screen", file=sys.stderr)
            mine.append(json.loads(record(cfg, kind, by=b["id"], **fields) if write else action_json(cfg, kind, by=b["id"], **fields)))
        sig = mine[-1] if mine else None
        w = st["waited"].get(b["id"]) or {}
        if sig and w.get("at") == sig["at"] and (w.get("over") or b.get("state") == "working"):
            if not w.get("over"):
                marks[b["id"]] = {"at": sig["at"], "over": True}  # it worked on: over for good, idle again or not
            sig = None
        elif sig and b.get("state") not in ("working", "") and b.get("since") and b["since"] > rexapi.parse_ts(sig["at"]):
            if w.get("at") != sig["at"]:
                marks[b["id"]] = {"at": sig["at"]}  # it went idle after it: waits on it
        if sig and (any(a["action"] == "send" and a.get("block") == b["id"] for a in log[next((i for i, a in enumerate(log) if a is sig), len(log)):])
                    or (sig.get("via") and sig["action"] == "ask" and b.get("screen_ask") != sig["text"])):
            sig = None
        b["signal"] = sig
        b["done"] = sig["text"] if sig and sig["action"] == "done" else ""
        b["ask"] = sig["text"] if sig and sig["action"] == "ask" else ""
        if b["ask"]:
            b["question"], b["sure"] = b["ask"], True
    if write and marks:
        update_state(cfg, lambda cur: cur["waited"].update(marks))
        st["waited"].update(marks)
    return agent_blocks


def pushes(st, agent_blocks, texts=None):
    """(state key, signal time, line for the orchestrator) for standing agent signals not pushed yet: a DONE once its
    finish checks pass (triage keeps b["done"] empty until then), an ask at once. The lines are texts.notice_done /
    notice_ask."""
    t = texts or burst.STARTER["texts"]
    out = []
    for b in agent_blocks:
        sig = b.get("signal")
        if b["role"] != "agent" or not sig:
            continue
        for kind, text in (("DONE", b.get("done")), ("ASK", b.get("ask"))):
            key = f"{kind}:{b['id']}"
            if text and not seen(st["pushed"].get(key), sig):
                out.append((key, sig["at"], burst.fill(t["notice_done" if kind == "DONE" else "notice_ask"], name=b["name"], what=text)))
    return out


def notify(cfg, agent_blocks):
    """Type each new DONE / NEEDS YOU (signals, then triage) into the orchestrator once per signal: st["pushed"] holds
    its time, under the state lock, so exactly once across serve restarts and a Board engine."""
    orch = orchestrator(agent_blocks)
    if not cfg["notify_orchestrator"] or not orch:
        return []
    texts = burst.load(cfg)["texts"]

    def push(st):
        todo = pushes(st, agent_blocks, texts)
        if todo and rexapi.typing(orch["id"], cfg["typing_marker"]):  # someone is mid-sentence there: next refresh
            return []
        sent = []
        for key, at, line in todo:
            rexapi.type_into(orch["id"], line, orch.get("app"))
            st["pushed"][key] = at
            sent.append(line)
        return sent
    return update_state(cfg, push)


def footer(cfg, name, report, sharing=(), others=(), finish=None, template=None, texts=None):
    """Conventions appended to a burst block's brief: the user's conventions text (burst.conventions) with the
    profile's finish paragraph, then what this run adds (a shared checkout, what other blocks hold)."""
    texts = texts or burst.STARTER["texts"]
    finish = finish or burst.fill(burst.STARTER["finish"]["report"], report=report, done=cfg["done_marker"])
    text = burst.fill(template or burst.conventions(), name=name, session=cfg["session"], ask=cfg["ask_marker"], finish=finish)
    out = ["", "---", "## rex-effort conventions (added by burst)", text]
    if sharing:
        out.append(burst.fill(texts["shared"], blocks=", ".join(sharing)))
    if others:
        out.append(texts["held"])
        out += [f"  - {n}: {h}" for n, h in others]
    return "\n".join(out) + "\n"


def parent_of(bl, spec, explicit=False):
    """The block id a burst records as its parent, from --parent (explicit: a name or id that must match) or the
    caller's $REX_BLOCK; None for the orchestrator, or a caller that is not a block of this effort."""
    if not spec:
        return None
    b = find(bl, spec) if explicit else next((b for b in bl if b["id"] == spec), None)
    return b["id"] if b and b["role"] != "orchestrator" else None


LINE_MAX = 2048  # bytes of one action-log line: long strings and lists are cut, and "cut": true says so
ACTIONS_MAX = 128 * 1024  # bytes of actions.jsonl before it becomes actions.1.jsonl (the one before it goes)
ACTIONS_RECENT = 200  # actions an EffortHome carries


def actions_path(cfg):
    return os.path.join(os.path.dirname(cfg["state"]), "actions.jsonl")


def action_json(cfg, action, at=None, by=None, **fields):
    """One action as its log line (README: Action log): one line of JSON under LINE_MAX bytes."""
    d = {"action": action, "effort": cfg["name"], "at": at or dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds"),
         "by": by, **fields}

    def cut(x, n):
        if isinstance(x, str):
            return x if len(x) <= n else x[:n] + "…"
        if isinstance(x, list):
            return [cut(v, n) for v in x[:max(1, n // 16)]]
        if isinstance(x, dict):
            return {k: cut(v, n) for k, v in x.items()}
        return x
    line, n = json.dumps(d, ensure_ascii=False), 1024
    while n and len(line.encode()) >= LINE_MAX:
        line, n = json.dumps({**cut(d, n), "cut": True}, ensure_ascii=False), n // 2
    return line


def record(cfg, action, by=None, **fields):
    """Append one action to the effort's action log: who did it (by: a block id, "app", "board"; default $REX_BLOCK, else
    $REX_EFFORT_BY), when, and what. Bounded: past ACTIONS_MAX bytes the file becomes actions.1.jsonl, replacing the
    one before, so at most two files' worth is kept. Several writers: one flock around the size check, the rename and
    the one-line append. Returns the line."""
    by = by or os.environ.get("REX_BLOCK") or os.environ.get("REX_EFFORT_BY") or None
    line = action_json(cfg, action, by=by, **fields)
    path = actions_path(cfg)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            if os.path.getsize(path) >= ACTIONS_MAX:
                os.replace(path, path[:-len(".jsonl")] + ".1.jsonl")
        except FileNotFoundError:
            pass
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        try:
            os.write(fd, (line + "\n").encode())
        finally:
            os.close(fd)
    return line


def actions(cfg, n=ACTIONS_RECENT):
    """The effort's last n actions (None: all kept), oldest first; a line that is not an action (cut off, written by hand) is skipped."""
    path, out = actions_path(cfg), []
    for f in (path[:-len(".jsonl")] + ".1.jsonl", path):
        try:
            with open(f, encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    try:
                        a = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(a, dict) and isinstance(a.get("action"), str) and isinstance(a.get("at"), str):
                        out.append(a)
        except OSError:
            continue
    rows = out[-n:] if n else out
    successors = {old: new for new, old in load_state(cfg)["predecessors"].items()}
    for row in rows:
        for key in ("by", "block"):
            if isinstance(row.get(key), str) and row[key] in successors:
                row[key] = successors[row[key]]
    return rows


def spawn(cfg, conf, p, name=None, dir=None, repo=None, branch=None, base="HEAD", brief=None, task=None, holds=(), parent=None):
    """A burst: a block in this effort's session for profile p (burst.resolve), in a new worktree of repo or in dir,
    started on a brief + footer and detached. Neither repo nor dir: the current directory, by the profile's place.
    parent: the block that started it (default $REX_BLOCK, see parent_of)."""
    if dir and repo:
        raise SystemExit("give --dir or --repo, not both")
    if not (dir or repo) and p.get("dir"):  # the profile's own folder
        dir = os.path.expanduser(p["dir"])
        os.makedirs(dir, exist_ok=True)
    if not (dir or repo):
        dir, repo = (os.getcwd(), None) if p["place"] == "dir" else (None, os.getcwd())
    if not (brief or task):
        raise SystemExit("give a prompt and/or --brief FILE")
    parts = [open(os.path.expanduser(brief)).read().rstrip()] if brief else []
    if task:
        parts.append(task if brief else f"# Task\n\n{task}")
    text = "\n\n".join(parts) + "\n"
    fallback = cfg["agent_cmd"] or "claude"
    # before anything is made: a bad profile stops here
    # Implementation note: a ./skill is checked in the source checkout; one missing from the new worktree's base fails after it is made
    burst.command(conf, p, fallback=fallback)
    burst.prompt(conf, p, "", "", os.path.realpath(os.path.expanduser(dir or repo)), "", "", fallback)
    sid = rexapi.session_id(cfg["session"])
    st = load_state(cfg)
    bl = blocks(cfg, sid)
    name = name or update_state(cfg, lambda s: burst.next_name(s, {b["name"] for b in bl}))
    if "/" in name:
        raise SystemExit("a block name can't contain '/' (it is the folder separator)")
    if any(b["name"] == name for b in bl):
        raise SystemExit(f"a block named {name} already exists")
    parent = parent_of(bl, successor(st, parent or os.environ.get("REX_BLOCK")), explicit=bool(parent))
    annotate(bl, st)
    sharing, made_tree = [], None
    if dir:
        path = os.path.realpath(os.path.expanduser(dir))
        if not os.path.isdir(path):
            raise SystemExit(f"{path} is not a directory")
        sharing = [b["name"] for b in sharers(gitinfo.toplevel(path), bl)]
        if sharing and not p.get("shared"):
            place = "use --dir with another jj workspace" if gitinfo.jj_only(path) else f"use --repo {path} for a worktree of its own"
            raise SystemExit(f"{path} is already the checkout of {', '.join(sharing)}. One writer per checkout: {place}, "
                             f"or --shared if this block only reads or leaves changes uncommitted.")
    else:
        src = os.path.realpath(os.path.expanduser(repo))
        if gitinfo.jj_only(src):
            raise SystemExit("Use --dir for an existing non-colocated jj workspace.")
        main, _ = gitinfo.repo_of(src)
        if not main:
            raise SystemExit(f"{repo} is not a git checkout")
        path = os.path.join(os.path.expanduser(conf["worktrees"]), f"{os.path.basename(main)}-{slug(name)}")
        if gitinfo.jj_only(main):
            main = src  # A colocated secondary has a Git checkout of its own.
        if os.path.exists(path):
            raise SystemExit(f"{path} exists")
        rexapi.run("git", "-C", main, "worktree", "add", "-q", "-b", branch or slug(name), path, base)
        made_tree = (main, branch or slug(name))
    base_dir = os.path.dirname(cfg["state"])
    bpath, report = (os.path.join(base_dir, d, f"{name}.md") for d in ("briefs", "reports"))
    for f in (bpath, report):
        os.makedirs(os.path.dirname(f), exist_ok=True)
    others = [(b["name"], held(b)) for b in bl if held(b)]
    with open(bpath, "w") as f:
        f.write(text.rstrip() + "\n" + footer(cfg, name, report, sharing, others, burst.finish(conf, p, report, cfg["done_marker"]), burst.conventions(conf), conf["texts"]))
    found = burst.skills(conf, p, path)
    native = found and burst.harness(conf, p, fallback).get("skills")
    rc = recorder.conf(cfg) or recorder.DEFAULTS
    marks = {"request": burst.fill(rc["request"], n="<pr>", worktree="<worktree>", tickets="<tickets>", repo="<repo>"),
             "done": rc["done"], "blocked": rc["blocked"]}
    first = burst.prompt(conf, p, name, cfg["session"], path, bpath, report, fallback, marks)
    cmd = burst.command(conf, p, first, fallback, burst.bundle(found, os.path.join(base_dir, "skills", name)) if native else None)
    thread, cmd = server_start(conf, p, fallback, path, first, cmd)
    made = json.loads(rexapi.rex("window", "new", name, "-s", sid, "-c", path, "--focus=false", "--json", "--", *supervisor.command(cmd)))
    bid = made["block_ids"][0]
    if not settle(bid, burst.harness(conf, p, fallback).get("dialogs") or {}, supervised=True):
        rexapi.rex("block", "close", "-s", sid, bid)
        if made_tree:  # nothing ran in it: don't leave the worktree and branch behind
            rexapi.run("git", "-C", made_tree[0], "worktree", "remove", "--force", path)
            rexapi.run("git", "-C", made_tree[0], "branch", "-D", made_tree[1])
        raise SystemExit(f"{name} exited right after starting; run it by hand to see why:\n  cd {shlex.quote(path)} && {shlex.join(cmd)}")
    fold = folder(cfg, {"name": name, "cwd": path, "app": "agent", "proc": "", "wlabel": None})
    rexapi.detach(sid, bid, fold, name)

    def record(st):
        st["spawned"][bid] = {"name": name, "dir": path, "brief": bpath, "report": report,
                              "task": task or first_heading(text), "shared": bool(sharing),
                              "profile": p["profile"], "kind": burst.kind(conf, p, fallback), "until": p["until"], "checks": burst.checks(conf, p), "parent": parent,
                              "branch": made_tree[1] if made_tree else gitinfo.branch(path),  # its PRs stay its after sweep
                              "at": dt.datetime.now(dt.timezone.utc).isoformat()}
        if holds:
            st["holds"][bid] = list(holds)
        if thread:  # the thread it resumes: its chat's record, exact (no find_rollout)
            put_transcript(st, bid, thread, "codex")
    update_state(cfg, record)
    return f"{fold}/{name} {bid}"



def successor(st, spec):
    """Only direct-command blocks migrate: each successor is already supervised."""
    if not spec:
        return spec
    hits = [new for new, old in st.get("predecessors", {}).items()
            if spec == old or (len(spec) >= 6 and old.endswith(spec))]
    return hits[0] if len(hits) == 1 else spec


def move_agent(st, old, new):
    """Transfer the live identity. Prior transcripts stay on their owning block."""
    st["predecessors"][new] = old
    for key in ("spawned", "holds", "waited", "nudged", "answered", "done_seen"):
        if old in st[key]:
            st[key][new] = st[key].pop(old)
    for kind in ("DONE", "ASK"):
        k = f"{kind}:{old}"
        if k in st["pushed"]:
            st["pushed"][f"{kind}:{new}"] = st["pushed"].pop(k)
    for sp in st["spawned"].values():
        if sp.get("parent") == old:
            sp["parent"] = new


def server_start(conf, p, fallback, path, first, cmd):
    """(thread, argv) for a harness with a "thread" and a "resume" line (Codex): the thread is started in its
    app-server daemon with the harness's thread settings, the profile's model and effort and the first message, and
    the block runs the resume line on it, a client of the daemon (codexserver). (None, cmd) when the harness has
    neither or the daemon can't be used: the block starts as before, and its rollout is found later (find_rollout)."""
    h = burst.harness(conf, p, fallback)
    if not (h.get("thread") and h.get("resume")):
        return None, cmd
    thread = codexserver.start_thread(path, h["thread"], first, burst.model(conf, p, fallback)[0], p.get("effort"))
    if not thread:
        return None, cmd
    return thread, [t.replace("{thread}", thread["session_id"]) for t in shlex.split(h["resume"])]


def settle(bid, dialogs, wait=8, sleep=time.sleep, supervised=False):
    """Watch a just-started block: answer each known startup dialog once; False if the program exits at once.
    Returns early once the screen is quiet (no dialog) for three seconds."""
    answered, quiet = set(), 0
    for _ in range(wait):
        sleep(1)
        if not rexapi.call(bid, "process") or (supervised and not supervisor.running(bid)):
            return False
        screen = rexapi.call(bid, "format", scrollback=False).get("content", "")
        hits = [t for t in dialogs if t in screen and t not in answered]
        for t in hits:
            rexapi.rex("send-key", "-b", bid, dialogs[t])
            answered.add(t)
        quiet = 0 if hits else quiet + 1
        if quiet >= 3:
            break
    return True


def unmet(b, commands=None, texts=None):
    """[(check, what is left)] for a burst block's finish checks; [] when finished or not a checked burst.
    A check that is not built in is the user's command of that name (burst.json check_commands); what is left
    for it ends with the command's last line of output. The wording is the user's (texts.left).
    Implementation note: commands run on every Board refresh (kept 30s); cache per head commit if one gets slow."""
    sp = b.get("spawn") or {}
    prs = b.get("prs") or []
    pr = next((x for x in prs if x["state"] == "OPEN"), prs[0] if prs else None)
    t = (texts or burst.STARTER["texts"])["left"]
    left = []

    def add(c, key, **kw):
        left.append((c, burst.fill(t[key], check=c, name=b["name"], report=sp.get("report") or "", n=pr["n"] if pr else "", **kw)))
    for c in sp.get("checks", []):
        if c == "report":
            if not os.path.exists(sp.get("report", "")):
                add(c, "report")
        elif c == "pr":
            if not pr:
                add(c, "pr")
        elif c == "green":
            if pr and pr["state"] == "OPEN" and pr["ci"] not in ("SUCCESS", ""):
                add(c, "green", ci=pr["ci"].lower())
        elif c == "proof":
            if pr and pr["state"] == "OPEN" and not pr.get("proof_ok"):
                add(c, "proof")
        elif c not in (commands or {}):
            add(c, "unknown")
        else:
            met, out = run_check(commands[c], sp.get("dir"), {"REX_EFFORT_BLOCK": b["name"], "REX_EFFORT_DIR": sp.get("dir") or "",
                                                              "REX_EFFORT_REPORT": sp.get("report") or "", "REX_EFFORT_PR": str(pr["n"]) if pr else ""})
            if not met:
                add(c, "custom", output=f": {out}" if out else "")
    return left


def triage(cfg, agent_blocks, st, now=None, conf=None):
    """Asks and finished blocks, judged by finish checks: a burst that says DONE with checks unmet is not finished.
    Sets b["left"] (what is left) and clears b["done"] for those; b["unfinished"] says it only once the burst stopped
    (idle / done) or said DONE, so one still working is not called unfinished. One that stayed unfinished
    through nudge_max nudges becomes an ask. Returns (asks, done)."""
    for b in agent_blocks:
        left = b["left"] = unmet(b, (conf or {}).get("check_commands"), (conf or {}).get("texts")) if b["role"] == "agent" else []
        stopped = b.get("state") in ("idle", "done") or bool(b["done"])
        b["unfinished"] = "; ".join(t for _, t in left) if stopped else ""
        if left:
            b["done"] = ""
            rec = st["nudged"].get(b["id"], {})
            if rec.get("n", 0) >= cfg["nudge_max"] and b["state"] in ("idle", "done") and not b["question"]:
                b["question"], b["sure"] = f"still unfinished after {rec['n']} nudges: {b['unfinished']}", True
    asks = [b for b in agent_blocks if b["question"] and st["answered"].get(b["id"]) not in (b["question"], (b.get("signal") or {}).get("at", b["question"]))]
    done = [b for b in agent_blocks if b["role"] == "agent" and b["done"] and not seen(st["done_seen"].get(b["id"]), b.get("signal"))
            and not landed(b)]
    return asks, done


def landed(b):
    """True when the block has PRs and every one is merged or closed: its DONE has nothing left for the human."""
    prs = b.get("prs") or []
    return bool(prs) and all(p["state"] in ("MERGED", "CLOSED") for p in prs)


def nudges(cfg, agent_blocks, st, now=None, conf=None):
    """[(block, text)] for idle, unfinished bursts: the first unmet check, once per state, up to nudge_max times.
    Pending checks are waited for, not nudged. The texts are the user's (burst.json nudges)."""
    now = now or dt.datetime.now(dt.timezone.utc)
    conf = conf or burst.STARTER
    texts, t = conf["nudges"], conf["texts"]
    out = []
    for b in agent_blocks:
        left = b["left"] if "left" in b else unmet(b, conf.get("check_commands"), t) if b["role"] == "agent" else []
        if not left:
            continue
        rec = st["nudged"].get(b["id"], {})
        check, _ = left[0]
        pr = (b.get("prs") or [None])[0]
        if b["state"] not in ("idle", "done") or b["question"] or not b["since"] \
                or (now - b["since"]).total_seconds() < cfg["nudge_after"] \
                or (check == "green" and pr and pr["ci"] in ("PENDING", "EXPECTED")) \
                or rec.get("n", 0) >= cfg["nudge_max"] or (rec.get("at") and rec["at"] >= b["since"].isoformat()):
            continue
        what = burst.fill(texts.get(check) or t["next"], check=check, report=b["spawn"].get("report") or "", done=cfg["done_marker"],
                          name=b["name"], n=pr["n"] if pr else "")
        out.append((b, burst.fill(t["nudge"], left="; ".join(x for _, x in left), next=what)))
    return out


def nudge(cfg, agent_blocks, conf=None):
    """Type each due nudge into its block and count it."""
    def go(st):
        sent = []
        for b, text in nudges(cfg, agent_blocks, st, conf=conf):
            if rexapi.typing(b["id"], cfg["typing_marker"]):  # someone is typing to it: next refresh
                continue
            rexapi.type_into(b["id"], text, b.get("app"))
            rec = st["nudged"].get(b["id"], {})
            st["nudged"][b["id"]] = {"n": rec.get("n", 0) + 1, "at": dt.datetime.now(dt.timezone.utc).isoformat()}
            sent.append(f"{b['name']}: {text}")
        return sent
    return update_state(cfg, go)


def settings(cfg):
    """Everything configurable as this effort resolves it, for the Board's Settings page and `rex-effort settings`:
    [{"key" (as config set takes it), "value", "source", "problem"}], the effort's own keys first, then burst.*."""
    raw = {}
    if cfg.get("_path"):
        with open(cfg["_path"]) as f:
            raw = json.load(f)
    conf = burst.load(cfg)
    known = set(MERGE) | set(conf.get("check_commands", {}))
    rows = []
    for k in DEFAULTS:
        if k == "burst":
            continue
        bad = [c for c in cfg[k] if c not in known] if k == "merge_ready" else []
        rows.append({"area": "Effort", "key": k, "value": cfg[k], "source": "effort" if k in raw else "built-in",
                     "problem": f"no check named {', '.join(bad)}: never merge-ready" if bad else ""})
    return rows + [{**r, "key": "burst." + r["key"]} for r in burst.settings(cfg)]


def handoff(cfg, d=None):
    """Markdown an orchestrator needs after losing context; also written to <state>/handoff.md. d: collect's, if at hand."""
    d = d or collect(cfg, dry=True)
    st = load_state(cfg)
    asks = {b["id"] for b in d["asks"]}
    out = [f"# Handoff: {cfg['session']} ({dt.datetime.now():%Y-%m-%d %H:%M})", "",
           "Regenerate with `rex-effort handoff`; add notes with `rex-effort note \"...\"`.", "", "## Blocks"]
    for b in d["blocks"]:
        if b["role"] == "cockpit":
            continue
        sp = b["spawn"]
        out += ["", f"### {b['name']} ({b['role']}, {b['state'] or '-'}, {'placed' if b['placed'] else 'detached'})",
                f"- id `{b['id']}`, dir `{b['cwd'] or '-'}`, branch `{gitinfo.branch(b['cwd']) or '-'}`"]
        if b["tickets"] or b["task"]:
            out.append(f"- {'tickets ' + ', '.join(b['tickets']) if b['tickets'] else 'task ' + b['task']}")
        if sp:
            out.append(f"- brief `{sp['brief']}`; report `{sp['report']}` ({'exists' if os.path.exists(sp['report']) else 'not written yet'})")
        if b["done"]:
            out.append(f"- DONE: {b['done']}")
        if b["id"] in asks:
            out.append(f"- ASK: {b['question']}")
        if held(b):
            out.append(f"- holds {held(b)}")
        if b["shared"]:
            out.append(f"- shares its checkout with {', '.join(b['shared'])}")
        if b["prs"]:
            out.append("- PRs " + ", ".join(f"{p['repo']}#{p['n']} {p['state']}" for p in b["prs"]))
    out += ["", "## Open PRs"]
    out += [f"- {p['repo']}#{p['n']} {','.join(p['tickets'])} {p['title']} (ci {p['ci'] or '-'}, review {p['review'] or '-'}, "
            f"block {p['block']['name'] if p['block'] else '-'})" for p in d["prs"] if p["state"] == "OPEN"] or ["- none"]
    out += ["", "## Notes"] + ([f"{i}. {n}" for i, n in enumerate(st["notes"], 1)] or ["- none"])
    text = "\n".join(out) + "\n"
    with open(os.path.join(os.path.dirname(cfg["state"]), "handoff.md"), "w") as f:
        f.write(text)
    return text


def handoff_json(cfg, live=None):
    """`handoff --json` (Handoff): a fresh handoff while the session is live; once it is gone (archived), the last one
    written, read only. at: when it was written; null with none. live None: ask Rex."""
    if live is None:
        try:
            live = bool(rexapi.session_id(cfg["session"]))
        except (SystemExit, RuntimeError):
            live = False  # archived, or its session ended: the last handoff written
    if live:
        return {"text": handoff(cfg), "at": dt.datetime.now().astimezone().isoformat(), "final": False}
    path = os.path.join(os.path.dirname(cfg["state"]), "handoff.md")
    try:
        with open(path) as f:
            text = f.read()
    except OSError:
        return {"text": "", "at": None, "final": True}
    return {"text": text, "at": dt.datetime.fromtimestamp(os.path.getmtime(path)).astimezone().isoformat(), "final": True}


def notes_json(notes):
    """`note --json` (Note[]): newest first; n is what `note --clear N` takes. A note is "YYYY-MM-DD HH:MM text"."""
    out = []
    for i, n in enumerate(notes, 1):
        m = re.match(r"(\d{4}-\d\d-\d\d \d\d:\d\d) (.*)", n, re.S)
        out.append({"n": i, "at": m[1] if m else None, "text": m[2] if m else n})
    return out[::-1]


LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}")


def new_problem(name, dir, sessions, efforts):
    """Why `new NAME --repo DIR` can't make this effort, or None. sessions: live Rex session labels; efforts: the
    configs' {name: session}."""
    if not LABEL.fullmatch(name or "") or name != name.strip():
        return f"{name!r}: a name is letters, digits, spaces, _ . - (no slash), 64 at most"
    cname = re.sub(r"[^A-Za-z0-9_.-]+", "-", name)
    if name in sessions:
        return f"a Rex session named {name} exists"
    if cname in efforts or name in efforts.values():
        return f"an effort named {name} exists"
    if not os.path.isdir(dir):
        return f"{dir} is not a directory"
    return None

# ---------- JSON for the Mac app (mac-app/src/shared/effort.ts is the contract) ----------

def host():
    """Where an effort runs: "local" until efforts on other `rex hosts` are read."""
    return "local"


CI = {"SUCCESS": "pass", "FAILURE": "fail", "ERROR": "fail", "PENDING": "pending", "EXPECTED": "pending"}


def pr_json(pr, ready):
    return {"repo": pr["repo"], "n": pr["n"], "url": pr["url"], "title": pr["title"], "state": pr["state"].lower(),
            "draft": pr.get("draft"), "ci": CI.get(pr["ci"]), "review": pr["review"].lower().replace("_", " ") or None, "merge_ready": ready,
            "tickets": pr["tickets"], "block": chat_of(pr), "via": pr.get("via")}


def chat_of(pr):
    """The block id whose chat made this PR: the live block, else its closed burst's (read from the archive)."""
    return pr["block"]["id"] if pr.get("block") else pr.get("from")


def harness_of(b):
    """The agent harness a block runs, as Rex's status names its app: 'claude' (claude-code), 'codex', 'opencode', …; None
    for a shell or a service."""
    app = (b.get("app") or "").lower()
    return "claude" if app.startswith("claude") else app or None


def block_json(b, ready, transcripts):
    sp = b.get("spawn") or {}
    return {**({"predecessor": b["predecessor"]} if b.get("predecessor") else {}),
            "id": b["id"], "name": b["name"], "role": b["role"], "state": b["state"],
            "folder": None if b["placed"] else b["folder"] or None, "placed": b["placed"], "host": host(),
            "cwd": b["cwd"], "ports": b.get("ports", []), "holds": b.get("holds", []), "now": b["now"],
            "task": b.get("task", ""), "ticket": (b.get("tickets") or [None])[0],
            "prs": [pr_json(p, ready(p)) for p in b.get("prs", [])],
            "parent": sp.get("parent"), "profile": sp.get("profile"), "until": sp.get("until"), "checks": sp.get("checks", []),
            "unfinished": b.get("unfinished") or None, "transcript": transcripts.get(b["id"], {}).get("transcript_path"),
            "brief": sp.get("brief"), "report": sp.get("report"), "branch": sp.get("branch"),
            "harness": sp.get("kind") or harness_of(b),  # the burst's harness kind, else what Rex's status names
            "since": b["since"].isoformat() if b.get("since") else None}


def inbox(d):
    """What needs the human: merge-ready PRs, asks, DONEs (the inbox command and the board JSON)."""
    out = [{"id": f"pr:{p['url']}", "kind": "merge", **({"generation": json.dumps([p["head"], p["updated"]], separators=(",", ":"))} if p.get("head") and p.get("updated") else {}), "block": chat_of(p),
            "title": f"MERGE {','.join(p['tickets'])} · {p['repo'].split('/')[1]}#{p['n']}", "text": p["title"]} for p in d["merge"]]
    for b in d["asks"]:
        sig = b.get("signal") or {}
        generation = sig.get("at") if sig.get("action") == "ask" and sig.get("at") else b.get("since")
        if isinstance(generation, dt.datetime):
            generation = generation.isoformat()
        out.append({"id": f"ask:{b['id']}", "kind": "ask", **({"generation": generation} if generation else {}),
                    "block": b["id"], "title": f"ASK {b['name']}", "text": b["question"]})
    for b in d["done"]:
        sig = b.get("signal") or {}
        event = {key: sig[key] for key in ("at", "generation") if sig.get(key)}
        out.append({"id": f"done:{b['id']}", "kind": "done", **event,
                    "block": b["id"], "title": f"DONE {b['name']}", "text": b["done"]})
    return out


def tickets_json(d):
    """Parent tickets and their children from tickets_dir, then every other ticket a PR names (state from Linear)."""
    urls = {}
    for p in d["prs"]:
        for t in p["tickets"] if p.get("via") else ():  # a PR that is not the effort's brings no tickets in
            urls.setdefault(t, []).append(p["url"])
    out = []
    for par in d["progress"]:
        out.append({"id": par["id"], "title": par["title"], "state": "", "parent": None, "prs": urls.get(par["id"], [])})
        out += [{"id": c["id"], "title": c["title"], "state": c["stage"], "parent": par["id"], "prs": urls.get(c["id"], [])}
                for c in par["children"]]
    seen = {t["id"] for t in out}
    lin = tickets.linear_states(urls)  # cached: collect asked for these already
    out += [{"id": t, "title": "", "state": lin.get(t, {}).get("name", ""), "parent": None, "prs": u}
            for t, u in sorted(urls.items()) if t not in seen]
    return out


def home(cfg, d):
    """`board --json`: EffortHome from collect()."""
    merge = {id(p) for p in d["merge"]}
    ready = lambda p: id(p) in merge
    tr = record_rollouts(cfg, d["blocks"])
    orch = orchestrator(d["agent_blocks"])
    return {"name": cfg["name"], "session": cfg["session"], "host": host(), "orchestrator": orch["id"] if orch else None,
            "blocks": [block_json(b, ready, tr) for b in d["blocks"]], "inbox": inbox(d),
            "prs": [pr_json(p, ready(p)) for p in d["prs"]], "tickets": tickets_json(d), "at": d["at"].astimezone().isoformat(),
            "notices": {k: burst.load(cfg)["texts"][f"notice_{k}"] for k in ("done", "ask")},  # how the engine types DONE / ASK into the orchestrator
            "prs_at": dt.datetime.fromtimestamp(d["prs_at"]).astimezone().isoformat() if d.get("prs_at") else None,
            "engine": d.get("engine"), "actions": actions(cfg)}


def closed_home(cfg):
    """EffortHome of an effort whose Rex session is gone: empty, so the app shows it closed and asks nothing of Rex."""
    return {"name": cfg["name"], "session": cfg["session"], "host": host(), "orchestrator": None, "blocks": [], "inbox": [],
            "prs": [], "tickets": [], "at": dt.datetime.now().astimezone().isoformat(),
            "notices": {k: burst.load(cfg)["texts"][f"notice_{k}"] for k in ("done", "ask")}, "prs_at": None, "engine": None,
            "actions": actions(cfg)}


def summary(cfg, live, d=None, problems=()):
    """`portfolio --json`: EffortSummary of one effort; d is its collect() when its session is live."""
    st = load_state(cfg)
    spawned = st["spawned"]
    since = [b["since"] for b in (d or {}).get("blocks", []) if b.get("since")]
    completed = {b["id"] for b in d["done"]} if d else set()
    activity = [{**{key: b[key] for key in ("id", "name", "role", "state")},
                 "profile": (b.get("spawn") or {}).get("profile"),
                 "since": b["since"].isoformat() if b.get("since") else None}
                for b in d["blocks"] if (b["role"] == "orchestrator" or (b.get("spawn") or {}).get("profile") is not None)
                and (b["state"] in ("working", "done") or b["id"] in completed)] if d else None
    return {"name": cfg["name"], "session": cfg["session"], "effort": "_path" in cfg, "host": host(), "live": live, "problems": list(problems),
            "needs_you": len(d["asks"]) + len(d["merge"]) if d else 0,  # what the dashboard's Needs you lists
            "activity": activity,
            "inbox": inbox(d) if d else None,  # those items, for the app's notifications; None = not collected
            "live_bursts": sum(b["id"] in spawned for b in d["blocks"]) if d else 0,
            "merge_ready": len(d["merge"]) if d else 0, "last_activity": max(since).isoformat() if since else None,
            "orchestrator": (orchestrator(d["agent_blocks"]) or {}).get("id") if d else None,
            "archived": None if live else st.get("closed")}  # `archive` ran and its session is gone


def portfolio():
    """EffortSummary for every effort config, live or not, then every live Rex session without one (effort: false,
    not collected: `board` shows its blocks when opened). Collects the live efforts in parallel, each in its own session."""
    live = {s["label"]: s["session_id"] for s in rexapi.sessions()}
    cfgs = []
    for path in sorted(glob.glob(os.path.join(CONFIG_DIR, "*.json"))):
        try:
            cfgs.append(load(path))
        except ValueError:
            continue  # doctor reports an unreadable config

    def one(cfg):
        rexapi.SESSION.set(live.get(cfg["session"]))  # block ids resolve in their own session (see cli.scope)
        d, found = None, []
        if cfg["session"] in live:
            try:
                d = collect(cfg, dry=True, sid=live[cfg["session"]])
                found += [d["prs_stale"]] if d.get("prs_stale") else []
            except Exception as e:
                found.append(f"collect failed: {str(e).strip()[-200:]}")
        try:
            found = doctor(cfg, set(live), d["blocks"] if d else None, others=False) + found
        except (Exception, SystemExit) as e:
            found.append(f"doctor failed: {str(e).strip()[-200:]}")
        return summary(cfg, cfg["session"] in live, d, found)
    with ThreadPoolExecutor(8) as ex:  # not rexapi.POOL: collect uses that one, a job waiting on its own pool can deadlock
        out = list(ex.map(one, cfgs))
    efforts = {s["session"] for s in out}
    out += [summary(load(label), True) for label in live if label not in efforts]
    return out


def put_transcript(st, block_id, hook, kind=None):
    session = hook.get("session_id")
    if not session:
        return
    old = dict(st["transcripts"].get(block_id, {}))
    previous = old.pop("previous", [])
    same = old.get("session_id") == session and old.get("kind", "claude") == (kind or "claude")
    if old and not same:
        previous = [*previous, old]
    st["transcripts"][block_id] = {"session_id": session, "transcript_path": hook.get("transcript_path") or
                                   (old.get("transcript_path") if same else None),
                                   **({"kind": kind} if kind else {}), **({"previous": previous} if previous else {}),
                                   **{k: old[k] for k in ("switch_at", "switch_model") if same and k in old}}


def record_transcript(cfg, block_id, hook, kind=None, token=None):
    """The SessionStart hook's {session_id, transcript_path} for a block, so the Mac app can show its chat. kind: the
    harness whose format the file is in, when not Claude Code's (the app picks its reader by it)."""
    def put(st):
        if token and token in st.get("starting", {}):
            st["starting"][token] = {"session_id": hook.get("session_id"), "transcript_path": hook.get("transcript_path")}
        elif token == st.get("generation", {}).get(block_id):
            put_transcript(st, block_id, hook, kind)
    update_state(cfg, put)


def find_rollout(cwd, since, needle, root=None, now=None):
    """The rollout file a Codex burst's thread writes (~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl, read
    only), or None until Codex has made it. Codex runs hooks in its shared server, where $REX_BLOCK is not the block's,
    and nothing it records names the terminal; so a burst's thread is found by what only it has: started at or after
    `since` in `cwd`, its first user message holding `needle` (the burst's brief path, one per block). `codex resume`
    appends to the same file, so the path stays right."""
    root = root or os.path.expanduser("~/.codex/sessions")
    cwd, start = os.path.realpath(cwd), since.timestamp() - 5  # a clock tick early: the thread can start with the block
    day, last = since.astimezone().date(), (now or dt.datetime.now().astimezone()).date()  # the folders are local dates
    while day <= last:
        d = os.path.join(root, f"{day:%Y/%m/%d}")
        for f in sorted(os.listdir(d)) if os.path.isdir(d) else ():  # by start time: the first that matches
            path = os.path.join(d, f)
            if f.startswith("rollout-") and f.endswith(".jsonl") and os.path.getmtime(path) >= start:
                meta = _rollout_head(path, needle)
                born = meta and rexapi.parse_ts(meta.get("timestamp") or "")
                if born and os.path.realpath(meta.get("cwd") or "") == cwd and born.timestamp() >= start:
                    return {"session_id": meta.get("id"), "transcript_path": path}
        day += dt.timedelta(days=1)
    return None


def _rollout_head(path, needle, lines=400):
    """A rollout's session_meta when its first user message holds needle, else None. Reads only up to that message."""
    meta = None
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for i, line in enumerate(f):
                if i >= lines:
                    return None
                if meta is None and "session_meta" in line[:160]:
                    d = json.loads(line)
                    meta = (d.get("payload") or {}) if d.get("type") == "session_meta" else None
                elif "UserMessage" in line:
                    item = (json.loads(line).get("payload") or {}).get("item") or {}
                    if item.get("type") == "UserMessage":
                        said = "".join(c.get("text") or "" for c in item.get("content") or [] if isinstance(c, dict))
                        return meta if needle in said else None
    except (OSError, ValueError, AttributeError):
        return None
    return None


def record_rollouts(cfg, blocks):
    """Record the rollout of each live Codex burst that has none yet (find_rollout); the effort's transcripts after."""
    st = load_state(cfg)
    for b in blocks:
        sp = b.get("spawn") or {}
        if sp.get("kind") == "codex" and b["id"] not in st["transcripts"] and sp.get("brief") and sp.get("at"):
            got = find_rollout(sp.get("dir") or b["cwd"], rexapi.parse_ts(sp["at"]), sp["brief"])
            if got:
                record_transcript(cfg, b["id"], got, kind="codex")
                st["transcripts"][b["id"]] = {**got, "kind": "codex"}
    return st["transcripts"]
