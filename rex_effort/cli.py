"""rex-effort CLI. The effort defaults to the current Rex session; pass -e NAME|PATH for another."""
import argparse
import datetime as dt
import glob
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile

from . import burst, effort, gitinfo, render, rexapi, tickets


def pr_ref(pr):
    return f"{pr['repo'].split('/')[1]}#{pr['n']}" if pr else "-"


def record_burst(cfg, out, harness):
    """The burst's action for spawn()'s "folder/name block-id"; its record says the rest."""
    bid = out.rsplit(" ", 1)[-1]
    sp = effort.load_state(cfg)["spawned"].get(bid, {})
    effort.record(cfg, "burst", block=bid, name=sp.get("name"), profile=sp.get("profile"), harness=sp.get("kind") or harness, branch=sp.get("branch"),
        dir=sp.get("dir"), brief=sp.get("brief"), report=sp.get("report"), task=sp.get("task"))


def signal(cfg, kind, text, bid=None):
    """`rex-effort done` / `ask`: record the calling block's signal (README: Signals). Its name from its burst record, else
    from Rex, which also says it is a block of this effort's session."""
    bid = bid or os.environ.get("REX_BLOCK")
    if not bid:
        sys.exit(f"rex-effort {kind}: run it in the agent's own block ($REX_BLOCK is not set)")
    if "_path" not in cfg:
        sys.exit(f"rex-effort {kind}: the session {cfg['session']!r} is not an effort")
    st = effort.load_state(cfg)
    bid = effort.successor(st, bid)
    name = st["spawned"].get(bid, {}).get("name")
    if not name:
        _, bl = rexapi.blocks(rexapi.session_id(cfg["session"]), only=bid)
        if not bl:
            sys.exit(f"rex-effort {kind}: {bid} is not a block of the session {cfg['session']!r}")
        name = bl[0]["name"]
    effort.record(cfg, kind, by=bid, block=bid, name=name, text=text or "finished")
    return f"{kind} recorded for {name}: the engine tells the orchestrator"


def open_board(cfg):
    """Add the Board window first in the effort's session."""
    sid = rexapi.session_id(cfg["session"])
    view = json.loads(rexapi.rex("session", "inspect", sid, "--json"))
    if any((w.get("label") or "").startswith("Board") for w in view["windows"]):
        sys.exit("a Board window already exists")
    me = os.path.realpath(sys.argv[0])
    cmd = [me, "-e", cfg.get("_path") or cfg["session"], "tui"]
    env_dir = os.path.dirname(effort.CONFIG_DIR)  # ~/.rex-effort: one dev-env pair (LINEAR_API_KEY) for every Board
    if os.path.exists(os.path.join(env_dir, ".env.onepass")):
        cmd = ["dev-env", "--"] + cmd
    made = json.loads(rexapi.rex("window", "new", "Board", "-s", sid, "-c", env_dir, "--focus=false", "--json", "--", *cmd))
    rexapi.api(sid, "session.move_window", window_id=made["window_id"], before_window_id=view["windows"][0]["window_id"])
    return f"Board window {made['window_id']}"


# Commands that never talk to Rex: they only read files, so they skip scope()'s rex process.
UNSCOPED = {"settings", "profiles", "prompt", "note"}


def scope(cfg):
    """An effort in another session than the caller's: address that session in every rex call from here on
    (rex resolves block ids within the caller's session otherwise). Its session id, or None: one rex process."""
    try:
        sid, here = rexapi.locate(cfg["session"])
    except RuntimeError:
        return None  # no Rex
    if sid and sid != here:
        os.environ["REX_SESSION"] = sid
        os.environ.pop("REX_BLOCK", None)
    return sid


def standing():
    """The effort bursts land in when the current session is not an effort: its config path, made with a Board on first use."""
    st = burst.load({})["standing"]
    name = st["session"]
    path = os.path.join(effort.CONFIG_DIR, f"{name}.json")
    if not any(s.get("label") == name for s in rexapi.sessions()):
        rexapi.rex("session", "new", name, "--window", "Home", "-c", os.path.expanduser(st["dir"]))
        if not os.path.exists(path):
            effort.init(name)
        open_board(effort.load(path))
    elif not os.path.exists(path):
        effort.init(name)
    return path


def ticket_brief(cfg, tid):
    """A ticket's brief from the effort's ticket source, images saved beside the effort's briefs. This shell usually has
    no LINEAR_API_KEY, so it is asked again under the dev-env pair the Board runs with."""
    assets = os.path.join(os.path.dirname(cfg["state"]), "briefs")
    got = tickets.brief(tid, cfg["tickets_dir"], assets)
    if not got and not os.environ.get("LINEAR_API_KEY") and os.path.exists(os.path.join(burst.HOME, ".env.onepass")):
        root = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
        out = subprocess.run(["dev-env", "--", sys.executable, "-m", "rex_effort.tickets", tid, cfg["tickets_dir"] or "", assets],
                             cwd=burst.HOME, env={**os.environ, "PYTHONPATH": root}, capture_output=True, text=True)
        try:
            got = json.loads(out.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            got = None
    if not got:
        sys.exit(f"no ticket source has {tid}: give --brief FILE, or set tickets_dir or LINEAR_API_KEY")
    return got


def transcript_hook(stdin=sys.stdin):
    """Claude Code's SessionStart hook (hooks/hooks.json): in a Rex block of an effort, record its session id and
    transcript path. Silent and never fails: what a SessionStart hook prints goes into the agent's context."""
    bid = os.environ.get("REX_BLOCK")
    if not bid:
        return
    try:
        hook = json.load(stdin)
        cfg = effort.load("")
        if "_path" in cfg:
            effort.record_transcript(cfg, bid, hook, token=os.environ.get("REX_EFFORT_GENERATION"))
    except (Exception, SystemExit):  # rexapi exits on a missing session or a failed rex call
        pass


def main(argv=None):
    ap = argparse.ArgumentParser(prog="rex-effort", description=__doc__)
    ap.add_argument("-e", "--effort", default="", help="effort name, config path, or Rex session label")
    sub = ap.add_subparsers(dest="cmd", required=True)
    supervise = sub.add_parser("supervise", help="keep a Rex agent block open across harness changes")
    supervise.add_argument("command", nargs=argparse.REMAINDER, help="the harness command and its arguments")
    sub.add_parser("tui", help="the cockpit")
    b = sub.add_parser("board", help="plain-text board"); b.add_argument("--dry-run", action="store_true")
    b.add_argument("--json", action="store_true", help="the effort home as JSON for the Mac app (EffortHome); never acts")
    sub.add_parser("init", help="write a starter config for the current session")
    n = sub.add_parser("new", help="new Rex session + effort config + Orchestrator window (+ Board window with board_window)")
    n.add_argument("name"); n.add_argument("--repo", default=os.getcwd(), help="checkout the orchestrator starts in")
    n.add_argument("--agent", default=None, help="harness name in burst.json agents, or a raw command, default claude; also saved as the effort's agent_cmd")
    n.add_argument("--model"); n.add_argument("--effort-level", dest="level", help="the harness's effort option")
    n.add_argument("--json", action="store_true", help='{"name", "session", "path"} of the new effort')
    sub.add_parser("open", help="add the Board window (the cockpit) first in the effort's session")
    sub.add_parser("detach", help="detach agent, service and recorder blocks into folders (label prefix); they keep running")
    sub.add_parser("place", help="place every detached block back in a window of its own")
    sub.add_parser("inbox", help="what needs you, as JSON (for the Rex hotkey)")
    pf = sub.add_parser("portfolio", help="working/blocked counts across all sessions")
    pf.add_argument("--json", action="store_true", help="every effort config, live or not, as JSON (EffortSummary[])")
    sv = sub.add_parser("serve", help="the engine and the one long-lived link to Rex: JSON lines on stdin / stdout (README); exits when stdin closes")
    sv.add_argument("--daemon", action="store_true", help="no stdin: serve the socket until killed (what launchd runs)")
    sv.add_argument("--install", action="store_true", help="a launchd agent keeps serve --daemon running, the Mac app closed or not")
    sv.add_argument("--uninstall", action="store_true", help="remove that launchd agent")
    sub.add_parser("transcript", help="SessionStart hook: record this block's agent transcript in effort state (reads the hook's JSON)")
    sub.add_parser("blocks", help="every block: name, role, state, ticket, PR, what it is doing now")
    BLOCK = "block name (e.g. sample-task), Rex block id, or its last 6+ characters"
    pk = sub.add_parser("capture", help="a block's screen"); pk.add_argument("name", help=BLOCK); pk.add_argument("-n", type=int, default=60, help="last N lines, scrollback included")
    tl = sub.add_parser("send", help="type text into a block, then Enter"); tl.add_argument("name", help=BLOCK); tl.add_argument("text")
    sw = sub.add_parser("switch", help="switch an agent block to a configured harness on a handoff")
    sw.add_argument("name", help=BLOCK)
    sw.add_argument("--agent", required=True)
    sw.add_argument("--model")
    sw.add_argument("--effort-level", dest="level")
    sw.add_argument("--interrupt", action="store_true", help="allow interrupting a working agent")
    cf = sub.add_parser("config", help="print the resolved config; or set, unset or patch a key in the effort's config (--global: of burst.json)")
    cf.add_argument("op", nargs="?", choices=["set", "unset", "patch"]); cf.add_argument("key", nargs="?", help="dotted path, e.g. burst.profiles.ui.model")
    cf.add_argument("value", nargs="?", help="JSON, else taken as a string"); cf.add_argument("--global", dest="glob", action="store_true", help="edit ~/.rex-effort/burst.json; keys are relative to it")
    ra = sub.add_parser("recorder-add", help="start a recorder block: a burst of the recorder profile, named recorder, recorder-2, …")
    ra.add_argument("-p", "--profile", default="recorder", help="the profile to start, default recorder")
    ra.add_argument("--name", default=None); ra.add_argument("--agent", default=None, help="harness name or raw command, default the profile's")
    r = sub.add_parser("retire", help="close the agent blocks whose PRs are all merged or closed (--yes); or close exactly BLOCK, now")
    r.add_argument("block", nargs="?", help=BLOCK + "; any block but the orchestrator and the Board")
    r.add_argument("--yes", action="store_true"); r.add_argument("--json", action="store_true", help="the lines as a JSON list")
    arc = sub.add_parser("archived", help="the effort's closed blocks, newest first: their transcript, saved screen, report and PRs")
    arc.add_argument("--json", action="store_true", help="as JSON (ArchivedBlock[])")
    cl = sub.add_parser("archive", aliases=["close"], help="archive the effort: write the final handoff, archive every block, kill its Rex session")
    cl.add_argument("--yes", action="store_true", help="do it; without it, only say what would be done")
    cl.add_argument("--json", action="store_true", help="the lines as a JSON list")
    dr = sub.add_parser("doctor", help="what is broken: settings, a missing Board or orchestrator, stale state, efforts whose session is gone")
    dr.add_argument("--json", action="store_true", help='{"problems": [...]}, exit 0')
    sw = sub.add_parser("sweep", help="clear finished work: retire done blocks, remove merged worktrees and branches, update checkouts")
    sw.add_argument("--yes", action="store_true", help="do it; without it, only say what would be done")
    sw.add_argument("--json", action="store_true", help="the lines as a JSON list")
    sw.add_argument("--skip", action="append", default=[], metavar="NAME", help="leave this block, worktree path or burst alone (repeatable)")
    sp = sub.add_parser("burst", help="new agent block from a profile (who) in a worktree or directory (where), started on a prompt or brief (what)")
    sp.add_argument("prompt", nargs="?", help="the task, or a ticket id alone: its text becomes the brief; with --brief it is added after the brief")
    sp.add_argument("-p", "--profile", help="profile in burst.json, default its \"default\"")
    sp.add_argument("--name", help="block name (the ticket id when there is one), default BURST-n")
    sp.add_argument("--repo", help="repo to make a new worktree of"); sp.add_argument("--dir", help="existing directory to work in, as it is")
    sp.add_argument("--branch", help="new worktree's branch, default the name's slug"); sp.add_argument("--base", default="HEAD", help="ref the new branch starts from")
    sp.add_argument("--brief", help="markdown brief; copied with a conventions footer")
    sp.add_argument("--agent", help="harness name in burst.json agents, or a raw command"); sp.add_argument("--model"); sp.add_argument("--effort-level", dest="level", help="the harness's effort option")
    sp.add_argument("--skill", action="append", help="a skill on top of the profile's: a name, a path, or ./path in the checkout; repeatable")
    sp.add_argument("--until", help="finish mode in burst.json finish: report, pr, green, standing, or one you added")
    sp.add_argument("--shared", action="store_true", help="allow a checkout another block already works in (no commits there)")
    sp.add_argument("--holds", default="", help="comma-separated things it holds, e.g. db:intent_seed,port:5186")
    sp.add_argument("--parent", help="block (name or id) that starts it, default the caller's $REX_BLOCK; the orchestrator means none")
    stg = sub.add_parser("settings", help="every setting as this effort resolves it, where each value comes from, and what is broken")
    stg.add_argument("--global", dest="glob", action="store_true", help="show the starter and burst.json without effort overrides")
    stg.add_argument("filter", nargs="?", help="only keys containing this"); stg.add_argument("--problems", action="store_true", help="only what is broken")
    stg.add_argument("--json", action="store_true", help="the rows as JSON (SettingRow[])")
    pfl = sub.add_parser("profiles", help="burst profiles, harnesses and finish modes as this effort resolves them")
    pfl.add_argument("--json", action="store_true", help="the resolved profiles as JSON (Profile[])")
    pm = sub.add_parser("prompt", help="a profile prompt's text; --set / --unset edit your copy in ~/.rex-effort/prompts")
    pm.add_argument("name", help="the profile's prompt: a file name (ui.md) or a path"); pm.add_argument("--json", action="store_true", help="as JSON (PromptFile)")
    pm.add_argument("--set", dest="text", help="write this text as your copy"); pm.add_argument("--unset", action="store_true", help="remove your copy: the built-in is read again")
    h = sub.add_parser("hold", help="declare what a block holds (db:x, a file, a server)"); h.add_argument("name", help=BLOCK); h.add_argument("items", nargs="+")
    rl = sub.add_parser("release", help="drop a block's holds (all when no items)"); rl.add_argument("name", help=BLOCK); rl.add_argument("items", nargs="*")
    sub.add_parser("holds", help="what every block holds: listening ports and declared holds")
    ho = sub.add_parser("handoff", help="what an orchestrator needs after losing context (also <state>/handoff.md)")
    ho.add_argument("--json", action="store_true", help="as JSON (Handoff); an effort whose session is gone gives its last handoff")
    dn = sub.add_parser("done", help="an agent block says it is finished: records the signal the orchestrator, inbox and app act on")
    dn.add_argument("text", nargs="*", help="the report path or one line")
    ak = sub.add_parser("ask", help="an agent block asks the human: records the signal; it stands until a reply is sent or the block works again")
    ak.add_argument("text", nargs="+", help="the one-sentence question")
    nt = sub.add_parser("note", help="add a dated note to the handoff; no text prints the notes"); nt.add_argument("text", nargs="?")
    nt.add_argument("--json", action="store_true", help="the notes after the change, newest first, as JSON (Note[])")
    nt.add_argument("--clear", type=int, metavar="N", help="remove note N")
    a = ap.parse_args(argv)

    if a.cmd == "supervise":
        effort.supervisor.supervise(a.command[1:] if a.command[:1] == ["--"] else a.command)
        return
    if a.cmd == "portfolio" and a.json:  # every effort, so no current one: runs outside Rex too
        print(json.dumps(effort.portfolio()))
        return
    if a.cmd == "transcript":
        transcript_hook()
        return
    if a.cmd == "serve":  # every effort, so no current one
        from . import serve
        if a.install or a.uninstall:
            print(serve.install(remove=a.uninstall))
            return
        serve.main(daemon=a.daemon)
        os._exit(0)  # don't wait for a board still asking GitHub: whoever asked has gone

    if a.cmd == "init":
        sid = rexapi.session_id(a.effort if a.effort and not effort.is_config_path(a.effort) else "")
        print(effort.init(rexapi.session_label(sid)))
        return
    if a.cmd == "new":
        repo = os.path.realpath(os.path.expanduser(a.repo))
        efforts = {os.path.splitext(os.path.basename(p))[0]: json.load(open(p)).get("session")
                   for p in glob.glob(os.path.join(effort.CONFIG_DIR, "*.json"))}
        bad = effort.new_problem(a.name, repo, {s.get("label") for s in rexapi.sessions()}, efforts)
        if bad:
            sys.exit(bad)
        conf = burst.load({})
        cmd = burst.command(conf, {"agent": a.agent or "claude", "model": a.model, "effort": a.level})
        rexapi.rex("api", "call", "session.create", json.dumps({"label": a.name, "initial_windows": [{
            "window_label": "Orchestrator", "layout": {"block": {"flavor": "com.superlogical.terminal.shell", "label": "Orchestrator",
                "options": {"command": effort.supervisor.command(cmd), "cwd": repo, "login": True, "interactive": True}}}}]}))
        path = effort.init(a.name)
        cfg = json.load(open(path)); cfg["orchestrator"] = "Orchestrator"
        if a.agent:
            cfg["agent_cmd"] = a.agent
        with open(path, "w") as f:
            json.dump(cfg, f, indent=2); f.write("\n")
        if effort.load(path)["board_window"]:  # serve is the engine; a Board only to look at
            board = open_board(effort.load(path))
            if not a.json:
                print(board)
        # in the log of the effort it was made from, where its card belongs; else the new effort's own
        try:
            here = effort.load("") if os.environ.get("REX_BLOCK") else {}
        except (RuntimeError, SystemExit):
            here = {}
        made = effort.load(path)
        effort.record(here if "_path" in here else made, "new", effort=made["name"], session=a.name, path=path, repo=repo)
        if a.json:
            print(json.dumps({"name": os.path.splitext(os.path.basename(path))[0], "session": a.name, "path": path}))
            return
        print(path)
        return
    if a.cmd == "settings" and a.glob:
        cfg = {**effort.DEFAULTS, "session": "", "name": ""}
    elif a.cmd == "burst" and not a.effort:
        try:
            cfg = effort.load("")
        except RuntimeError:  # not in a Rex session at all
            cfg = {}
        if "_path" not in cfg:
            cfg = effort.load(standing())  # not in an effort's session: the standing Burst session
    else:
        try:
            cfg = effort.load(a.effort)
        except RuntimeError:  # outside Rex with no -e (the Mac app's new-effort dialog): global settings only
            if a.effort or not (a.cmd in ("settings", "profiles") or (a.cmd == "config" and a.glob)):
                raise
            cfg = {**effort.DEFAULTS, "session": "", "name": ""}
    if a.cmd in ("done", "ask"):
        print(signal(cfg, a.cmd, " ".join(a.text).strip()))
        return
    sid = scope(cfg) if a.cmd not in UNSCOPED and cfg.get("session") else None  # no session: global settings outside Rex
    if a.cmd == "tui":
        from . import tui
        tui.run(cfg)
    elif a.cmd == "board" and a.json:
        print(json.dumps(effort.home(cfg, effort.collect(cfg, sid=sid, dry=True))))
    elif a.cmd == "board":
        print(render.board(effort.collect(cfg, sid=sid, dry=a.dry_run)))
    elif a.cmd == "config" and a.op:
        if not a.key or (a.op != "unset" and a.value is None):
            sys.exit("usage: rex-effort config set KEY VALUE | config patch KEY OBJECT | config unset KEY [--global]")
        path = burst.GLOBAL if a.glob else cfg.get("_path")
        if a.glob:  # the Settings page shows burst.* keys; burst.json itself has no prefix
            a.key = a.key.removeprefix("burst.")
        if not path:
            sys.exit(f"the session {cfg['session']!r} has no effort config; run rex-effort init first")
        if a.glob:
            burst.load({})  # writes the starter on first use
        print(effort.config_edit(path, a.key, a.value, a.op == "unset", patch=a.op == "patch"))
    elif a.cmd == "config":
        print(json.dumps(cfg, indent=2))
    elif a.cmd == "open":
        print(open_board(cfg))
    elif a.cmd == "detach":
        print("\n".join(effort.detach(cfg)) or "nothing to detach")
    elif a.cmd == "place":
        print("\n".join(effort.place(cfg)) or "nothing detached")
    elif a.cmd == "inbox":
        d = effort.collect(cfg, sid=sid, dry=True)
        items = [{"id": f"pr:{p['url']}", "title": f"MERGE {','.join(p['tickets'])} · {p['repo'].split('/')[1]}#{p['n']}", "subtitle": p["title"]} for p in d["merge"]]
        items += [{"id": b["id"], "title": f"ASK {b['name']}", "subtitle": b["question"][:160]} for b in d["asks"]]
        items += [{"id": b["id"], "title": f"DONE {b['name']}", "subtitle": b["done"][:160]} for b in d["done"]]
        print(json.dumps(items))
    elif a.cmd == "blocks":
        d = effort.collect(cfg, sid=sid, dry=True)
        asks, done = {b["id"] for b in d["asks"]}, {b["id"] for b in d["done"]}
        for b in d["blocks"]:
            if b["role"] == "cockpit":
                continue
            pr = b["prs"][0] if b["prs"] else None
            mark = "ASK" if b["id"] in asks else "DONE" if b["id"] in done else "LEFT" if b.get("unfinished") else "-"
            what = ",".join(b["tickets"]) or b["task"] or "-"
            extra = " ".join(x for x in (effort.held(b), "shared" if b["shared"] else "") if x) or "-"
            print(f"{b['name']:<22} {b['role']:<12} {b['state'] or '-':<8} {mark:<5} {what[:28]:<28} {pr_ref(pr):<14} {extra[:30]:<30} "
                  f"{(b['done'] if mark == 'DONE' else b['unfinished'] if mark == 'LEFT' else b['now'])[:90]}")
    elif a.cmd == "switch":
        if "_path" not in cfg:
            sys.exit(f"{cfg['session']} is not a configured effort")
        from .switch import switch
        try:
            print(switch(cfg, sid or rexapi.session_id(cfg["session"]), a.name, a.agent, a.model, a.level, a.interrupt))
        except (RuntimeError, OSError) as exc:
            sys.exit(f"switch: {exc}")
    elif a.cmd in ("capture", "send", "hold", "release"):
        sid = rexapi.session_id(cfg["session"])
        _, bl = rexapi.blocks(sid, cfg["ask_marker"], cfg["done_marker"], cfg["typing_marker"])
        b = effort.find(bl, effort.successor(effort.load_state(cfg), a.name))
        if a.cmd == "send":
            rexapi.type_into(b["id"], a.text, b.get("app"))
            print(f"sent to {b['name']}")
            effort.record(cfg, "send", block=b["id"], name=b["name"], text=a.text)
        elif a.cmd == "capture":
            print("\n".join(rexapi.rex("capture", "-b", b["id"], "--trim", "--unwrap").splitlines()[-a.n:]))
        else:
            def change(st):
                cur = st["holds"].get(b["id"], [])
                cur = cur + [i for i in a.items if i not in cur] if a.cmd == "hold" else [i for i in cur if a.items and i not in a.items]
                st["holds"][b["id"]] = cur
                return cur
            print(f"{b['name']} holds {' '.join(effort.update_state(cfg, change)) or 'nothing declared'}")
    elif a.cmd == "holds":
        bl = effort.blocks(cfg, sid or rexapi.session_id(cfg["session"]))
        effort.annotate(bl, effort.load_state(cfg))
        rows = [f"{b['name']:<22} {effort.held(b)}" for b in bl if effort.held(b)]
        print("\n".join(rows) or "nothing held")
    elif a.cmd == "burst":
        conf = burst.load(cfg)
        p = burst.resolve(conf, a.profile, agent=a.agent, model=a.model, effort=a.level, until=a.until, shared=a.shared, skills=a.skill)
        said = burst.model(conf, p, cfg["agent_cmd"] or "claude")[1]
        if said:
            print(f"warning: {said}", file=sys.stderr)
        for k in burst.ignored(conf, p, cfg["agent_cmd"] or "claude"):
            print(f"warning: harness {p.get('agent') or cfg['agent_cmd'] or 'claude'} has no {k} flag: {p[k]!r} is ignored", file=sys.stderr)
        tid = (a.prompt or a.name or "") if not a.brief else ""  # a ticket id alone: `burst DEMO-1` or `burst --name DEMO-1`
        tmp = None
        if re.fullmatch(cfg["ticket"], tid) and gitinfo.ticket_ids(cfg["ticket"], tid):
            with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
                f.write(ticket_brief(cfg, tid)["text"])
            tmp = a.brief = f.name
            a.name, a.prompt = a.name or tid, None
        try:
            out = effort.spawn(cfg, conf, p, a.name, dir=a.dir, repo=a.repo, branch=a.branch, base=a.base, brief=a.brief,
                               task=a.prompt, holds=[x for x in a.holds.split(",") if x], parent=a.parent)
            print(out)
            record_burst(cfg, out, p.get("agent") or cfg["agent_cmd"] or "claude")
        finally:
            if tmp:
                os.unlink(tmp)
    elif a.cmd == "settings":
        rows = [r for r in effort.settings(cfg) if (not a.filter or a.filter in r["key"]) and (r["problem"] or not a.problems)]
        if a.json:
            print(json.dumps(rows))
            return
        for i, r in enumerate(rows):
            if not i or rows[i - 1]["area"] != r["area"]:
                print(f"\n{r['area']}")
            v = r["value"] if isinstance(r["value"], str) else json.dumps(r["value"])
            print(f"  {r['key']:<44} {r['source']:<9} {v[:90]}" + (f"\n  {'':<44} !! {r['problem']}" if r["problem"] else ""))
        print(f"{len(rows)} settings, {sum(bool(r['problem']) for r in rows)} with a problem. Change one: rex-effort config set KEY VALUE (--global for every effort)")
    elif a.cmd == "profiles" and a.json:
        print(json.dumps(burst.profiles(cfg, fallback=cfg.get("agent_cmd") or "claude")))
    elif a.cmd == "profiles":
        conf = burst.load(cfg)
        for n, p in conf["profiles"].items():
            p = burst.resolve(conf, n)
            print(f"{'*' if n == conf.get('default') else ' '} {n:<12} until {p['until']:<9} {p['place']:<9} {shlex.join(burst.command(conf, p))}"
                  + (f"  skills: {', '.join(p['skills'])}" if p["skills"] else ""))
        print(f"harnesses: {', '.join(conf['agents'])}\nfinish modes: {', '.join(conf['finish'])}\nglobal: {burst.GLOBAL}")
    elif a.cmd == "prompt":
        conf = burst.load(cfg)
        if a.text is not None or a.unset:
            print(burst.write_prompt(conf, a.name, None if a.unset else a.text))
        else:
            info = burst.prompt_info(conf, a.name)
            print(json.dumps(info) if a.json else info["text"])
    elif a.cmd == "handoff" and a.json:
        print(json.dumps(effort.handoff_json(cfg)))
    elif a.cmd == "handoff":
        print(effort.handoff(cfg), end="")
    elif a.cmd == "note":
        def change(st):
            if a.clear:
                if not 1 <= a.clear <= len(st["notes"]):
                    raise SystemExit(f"no note {a.clear}")
                st["notes"].pop(a.clear - 1)
            elif a.text:
                st["notes"].append(f"{dt.datetime.now():%Y-%m-%d %H:%M} {a.text}")
            return st["notes"]
        notes = effort.update_state(cfg, change) if a.text or a.clear else effort.load_state(cfg)["notes"]
        if a.text or a.clear:
            effort.record(cfg, "note", **({"cleared": a.clear} if a.clear else {"text": a.text}))
        print(json.dumps(effort.notes_json(notes)) if a.json else "\n".join(f"{i}. {n}" for i, n in enumerate(notes, 1)) or "no notes")
    elif a.cmd == "recorder-add":
        sid = rexapi.session_id(cfg["session"])
        _, bl = rexapi.blocks(sid, cfg["ask_marker"], cfg["done_marker"], cfg["typing_marker"])
        names = {b["name"] for b in bl}
        name = a.name or next(n for n in ["recorder"] + [f"recorder-{i}" for i in range(2, 99)] if n not in names)
        conf = burst.load(cfg)
        p = burst.resolve(conf, a.profile, agent=a.agent)
        out = effort.spawn(cfg, conf, p, name, task="Wait for recording requests.")
        print(out)
        record_burst(cfg, out, p.get("agent") or cfg["agent_cmd"] or "claude")
    elif a.cmd == "portfolio":
        for label, c in rexapi.portfolio():
            print(f"{label}: " + " ".join(f"{k} {v}" for k, v in sorted(c.items())))
    elif a.cmd == "doctor":
        found = effort.doctor(cfg)
        if a.json:
            print(json.dumps({"problems": found}))
            return
        print("\n".join(found) or f"{cfg['session']}: nothing broken")
        sys.exit(1 if found else 0)
    elif a.cmd == "sweep":
        got = {}
        did = effort.sweep(cfg, effort.collect(cfg, sid=sid, dry=True), dry=not a.yes, skip=a.skip, got=got)
        if a.yes:  # a preview is no action
            effort.record(cfg, "sweep", **got)
        if a.json:
            print(json.dumps(did))
            return
        print("\n".join(did + ([] if a.yes or not did else ["rex-effort sweep --yes does it"])) or "nothing to sweep")
    elif a.cmd == "retire" and a.block:
        d = effort.collect(cfg, sid=sid, dry=True)
        b = effort.find([b for b in d["blocks"] if b["role"] != "cockpit"], effort.successor(effort.load_state(cfg), a.block))
        if b["role"] == "orchestrator":
            sys.exit(f"{b['name']} is the orchestrator: rex-effort close ends the whole effort")
        screen = effort.retire(cfg, b)
        effort.record(cfg, "retire", block=b["id"], name=b["name"], screen=screen)
        lines = [f"retired {b['name']} → {screen or 'no screen saved'}"]
        print(json.dumps(lines) if a.json else lines[0])
    elif a.cmd == "archived":
        arch = effort.archived(cfg, rexapi.live_ids(sid))  # ids only, no fan-out; no sid: every burst in it is closed
        if a.json:
            print(json.dumps(arch))
            return
        for x in arch:
            print(f"{x['closed_at'][:16]} {x['name']:<22} {x['role']:<12} {x['transcript'] or x['screen'] or '-'}")
        if not arch:
            print("nothing archived")
    elif a.cmd in ("archive", "close"):
        try:
            d = effort.collect(cfg, sid=sid, dry=True)
        except SystemExit:  # its session is gone already: archive what is left of it
            d = {"sid": None, "blocks": []}
        lines = effort.close_effort(cfg, d, dry=not a.yes)
        if a.yes:
            effort.record(cfg, "archive", session=cfg["session"],
                          closed=[{"block": b["id"], "name": b["name"]} for b in d["blocks"] if b["role"] != "cockpit"])
        print(json.dumps(lines) if a.json else "\n".join(lines + ([] if a.yes else ["rex-effort archive --yes does it"])), flush=True)
        if a.yes:
            effort.end_session(d)  # last: an orchestrator running this ends with its session
    elif a.cmd == "retire":
        d = effort.collect(cfg, sid=sid, dry=True)
        screens = {}
        for b in d["retire"] if a.yes else ():
            screens[b["id"]] = effort.retire(cfg, b)
            effort.record(cfg, "retire", block=b["id"], name=b["name"], screen=screens[b["id"]])
        lines = [f"retired {b['name']} → {screens[b['id']]}" if a.yes else f"would retire {b['name']}" for b in d["retire"]]
        print(json.dumps(lines) if a.json else "\n".join(lines) or "nothing to retire")


if __name__ == "__main__":
    main()
