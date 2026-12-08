"""Rex primitives: sessions, terminals (placed in a window or detached), agent status, screens, layout moves."""
import contextvars
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

REX = shutil.which("rex") or os.path.expanduser("~/.local/bin/rex")
TERM = "com.superlogical.terminal"
SNAP = os.path.join(os.path.dirname(__file__), "snap.lua")
EPHEMERAL = 49152  # ports from here up are where agents' own helper servers land: not shown
WAITING = ("blocked", "done", "idle")
POOL = ThreadPoolExecutor(16)
LINK = None  # rex-effort serve's serve.Link: snap(), sessions() and api() ask over it instead of starting a rex process
SESSION = contextvars.ContextVar("rex_session", default=None)  # set: rex calls address this session, not $REX_SESSION


def pmap(fn, items):
    """POOL.map, each call in a copy of the caller's context, so SESSION carries into the pool."""
    ctx = contextvars.copy_context()
    return POOL.map(lambda x: ctx.copy().run(fn, x), items)


def run(*argv, input=None, env=None):
    p = subprocess.run(argv, capture_output=True, text=True, input=input, env=env)
    if p.returncode:
        raise RuntimeError(f"{' '.join(argv[:4])}: {p.stderr.strip()[:300]}")
    return p.stdout


def rex(*a):
    """rex, in SESSION when set (portfolio collects efforts in parallel threads, so it can't set $REX_SESSION)."""
    sid = SESSION.get()
    env = {**{k: v for k, v in os.environ.items() if k != "REX_BLOCK"}, "REX_SESSION": sid} if sid else None
    return run(REX, *a, env=env)


def api(sid, method, **args):
    if LINK:
        return LINK.request("call", method=method, args={"session_id": sid, **args}) or {}
    out = rex("api", "call", "-s", sid, method, json.dumps(args))
    return json.loads(out) if out.strip() else {}


def call(block, method, **args):
    try:
        return json.loads(rex("block", "call", "-b", block, method, json.dumps(args)))
    except Exception:
        return {}


def parse_ts(s):
    s = re.sub(r"(\.\d{6})\d+", r"\1", s or "")
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def age(ts):
    if not ts:
        return "-"
    m = int((dt.datetime.now(dt.timezone.utc) - ts).total_seconds() // 60)
    return f"{m}m" if m < 60 else f"{m // 60}h{m % 60:02d}" if m < 1440 else f"{m // 1440}d"


def sessions():
    if LINK:
        return LINK.request("call", method="session.list", args={})["sessions"]
    return json.loads(rex("ls", "--json"))["sessions"]


def snap(**args):
    """Run snap.lua: every Rex question rex-effort has about a session, in one process (or one request on LINK)."""
    if LINK:
        return LINK.request("snap", args=args) or {}
    return json.loads(rex("do", SNAP, "--json", "--args", json.dumps(args)) or "{}")


def locate(name=""):
    """(the session id name gives or None, the caller's session id or None): one rex process. name is a label, an id,
    or '' / a block id for the caller's session (its $REX_BLOCK, else $REX_SESSION, as rex itself resolves it)."""
    if SESSION.get():  # rex() addresses that session, not the caller's block
        block, here = "", SESSION.get()
    else:
        block, here = os.environ.get("REX_BLOCK", ""), os.environ.get("REX_SESSION", "")
    r = snap(name=name, block=block, session=here)
    return r.get("sid"), r.get("here")


def session_id(name=""):
    """A session id from a label, an id, a block id, or '' for the session of $REX_BLOCK."""
    if name.startswith("session:"):
        return name
    sid, _ = locate(name)
    if sid:
        return sid
    if not name or name.startswith("block:"):  # no $REX_BLOCK: a client outside any block (the Mac app, a plain terminal)
        raise RuntimeError("not in a Rex session; name one with -e")
    raise SystemExit(f"no Rex session named {name}")


def live_ids(sid):
    """The ids of the blocks in a session; none when sid is None (its session is gone) or Rex can't say."""
    try:
        return {b["block_id"] for b in api(sid, "session.list_blocks").get("blocks", [])} if sid else set()
    except RuntimeError:
        return set()


def session_label(sid):
    return next((s["label"] for s in sessions() if s["session_id"] == sid), sid)


def last_said(screen):
    """Codex reports no status message; use its last narration line instead."""
    said = [l[2:].strip() for l in screen.splitlines()
            if l.startswith("• ") and not re.match(r"• (Ran|Edited|Explored|Working|Waiting|Called)\b", l)]
    return said[-1] if said else ""


def activity(b):
    """One line of what the terminal is doing now: the pending approval, else the agent's latest step."""
    lines = [l.strip() for l in b["screen"].splitlines() if l.strip()]
    if b["state"] == "blocked":
        cmd = next((l[2:] for l in lines if l.startswith("$ ")), "") or next((l for l in lines if re.match(r"(Bash|Edit|Write|Read)\(", l)), "")
        return f"approve: {cmd}" if cmd else (b["msg"] or "waiting for approval")
    steps = [l[2:] for l in lines if l[:2] in ("• ", "⏺ ") and not re.match(r"(Working|Waiting) \(", l[2:])]
    if b["app"] and steps:
        return steps[-1]
    if b["app"]:
        return b["msg"]
    return lines[-1] if lines else ""


def budget(screen):
    """Context and quota as agent footers print them (Claude Code today)."""
    bits = {}
    m = re.search(r"(\d+)% (?:until auto-compact|context left)", screen)
    if m:
        bits["ctx_left"] = int(m.group(1))
    m = re.search(r"│ (\d+(?:\.\d+)?k) │", screen)
    if m:
        bits["tokens"] = m.group(1)
    m = re.search(r"wk [▮▯]+ (\d+)%", screen)
    if m:
        bits["week"] = int(m.group(1))
    return bits


def _marked(marker):
    return re.compile(r"^[\s•⏺]*" + re.escape(marker) + r"\s*(.+)")


def last_marked(screen, marker):
    """Text after the last line that starts with marker (bullets and indentation allowed), else ''."""
    hits = [m.group(1) for m in map(_marked(marker).match, screen.splitlines()) if m]
    return hits[-1].strip() if hits else ""


def open_ask(screen, ask_marker, done_marker, prompt_marker):
    """The last ask on screen while nothing came after it, else ''. A later done line answers it, and so does a
    submitted prompt line (prompt_marker with text after it) below it: the last prompt line is the live input, not one."""
    lines = screen.splitlines()
    ask = [i for i, l in enumerate(lines) if _marked(ask_marker).match(l)]
    if not ask:
        return ""
    after = lines[ask[-1] + 1:]
    prompts = [l for l in after if re.match(prompt_marker, l)][:-1]
    if any(_marked(done_marker).match(l) for l in after) or any(re.match(prompt_marker + r" ?\S", l) for l in prompts):
        return ""
    return _marked(ask_marker).match(lines[ask[-1]]).group(1).strip()


def _fill(b, raw, ask_marker, done_marker, prompt_marker):
    """b's status, folder, process, screen and ports from what snap.lua asked its terminal."""
    recs = (raw.get("status") or {}).get("records") or []
    root = next((r for r in recs if r.get("state") == "blocked"), None) or next((r for r in recs if not r.get("id")), recs[0] if recs else {})
    b["state"], b["app"], b["msg"] = root.get("state", ""), root.get("app", ""), root.get("msg", "")
    b["since"] = parse_ts(root.get("updated_at"))
    proc = raw.get("process") or {}
    fg = proc.get("foreground") or proc.get("child") or {}
    b["cwd"], b["proc"] = fg.get("cwd", ""), fg.get("name", "")
    b["pid"] = (proc.get("child") or fg).get("pid")
    b["ports"] = sorted({p["port"] for p in (raw.get("ports") or {}).get("ports") or []
                         if p.get("protocol", "tcp") == "tcp" and p.get("port", EPHEMERAL) < EPHEMERAL})
    b["screen"] = (raw.get("screen") or {}).get("content", "")
    b["msg"] = b["msg"] or (last_said(b["screen"]) if b["app"] else "")
    b["now"] = activity(b)
    # The printed markers: only the fallback for an agent that never runs `rex-effort done` / `ask` (effort.signals)
    b["screen_ask"] = open_ask(b["screen"], ask_marker, done_marker, prompt_marker)
    b["screen_done"] = last_marked(b["screen"], done_marker)
    b["ask"] = b["done"] = ""  # set from the action log by effort.signals
    b["signal"] = None
    if b["state"] == "blocked" and b["app"]:
        b["question"], b["sure"] = b["now"], True
    elif b["state"] in WAITING and b["app"] and b["msg"].rstrip().endswith("?"):
        b["question"], b["sure"] = b["msg"].strip(), False
    else:
        b["question"], b["sure"] = "", False


def blocks(sid, ask_marker="NEEDS YOU:", done_marker="DONE:", prompt_marker=r"^[❯›]\xa0?", only=None, view=None):
    """Every terminal in the session with name, folder (label 'Folder/name'), placement, status, screen and listening
    ports (TCP, below the ephemeral range, of the block's processes as Rex reports them). One rex process.
    only: just that block (none when it is gone), placed by `view`, the session's layout from an earlier call."""
    s = snap(sid=sid, only=only) if only else snap(sid=sid)
    view = s.get("view") or view or {}
    where = {}
    for w in view.get("windows") or []:
        wl = w.get("label") or f"Window {w['window_id'][-8:]}"
        n = sum(len(layer.get("blocks") or []) for layer in w.get("layers") or [])
        for layer in w.get("layers") or []:
            for b in layer.get("blocks") or []:
                where[b["block_id"]] = (w["window_id"], wl, n)
    out = []
    for raw in s.get("blocks") or []:
        b = raw["block"]
        if b.get("creator_name") != TERM:
            continue
        label = b.get("label") or ""
        folder, _, short = label.rpartition("/")
        win, wl, n = where.get(b["block_id"], (None, None, 0))
        name = short if label not in ("", "shell") else wl or b["block_id"][-8:]
        out.append({"id": b["block_id"], "window": win, "wlabel": wl, "name": name, "folder": folder, "label": label,
                    "placed": b.get("placement") == "placed", "nblocks": n})
        _fill(out[-1], raw, ask_marker, done_marker, prompt_marker)
    return view, out


def status_counts(sid):
    view = json.loads(rex("session", "inspect", sid, "--json"))
    ids = [b["block_id"] for b in api(sid, "session.list_blocks").get("blocks", [])]
    counts = {}
    for recs in pmap(lambda i: call(i, "program_status").get("records") or [], ids):
        if recs:
            st = "blocked" if any(r.get("state") == "blocked" for r in recs) else recs[0].get("state", "")
            counts[st] = counts.get(st, 0) + 1
    return counts


def portfolio():
    """[(session label, {state: count})] for every session on the server."""
    ss = sessions()

    def one(s):
        try:
            return status_counts(s["session_id"])
        except Exception:
            return None
    return [(s["label"], c) for s, c in zip(ss, ThreadPoolExecutor(8).map(one, ss)) if c is not None]


def detach(sid, block_id, folder, name):
    api(sid, "session.set_block_label", block_id=block_id, label=f"{folder}/{name}")
    api(sid, "session.detach_block", block_id=block_id)


def show_in_window(sid, block_id, window="Block"):
    """Place one detached block in the single Block window; whatever that window showed is detached again."""
    view = json.loads(rex("session", "inspect", sid, "--json"))
    win = next((w for w in view["windows"] if w.get("label") == window), None)
    if win is None:
        made = json.loads(rex("window", "new", window, "-s", sid, "--focus=false", "--json"))
        api(sid, "session.move_block", block_id=block_id, anchor_block_id=made["block_ids"][0])
        rex("block", "close", made["block_ids"][0])
        wid, shown = made["window_id"], []
    else:
        wid = win["window_id"]
        shown = [b["block_id"] for layer in win["layers"] for b in layer["blocks"]]
        if block_id not in shown:
            api(sid, "session.move_block", block_id=block_id, anchor_block_id=shown[0])
        shown = [s for s in shown if s != block_id]
    for old in shown:
        api(sid, "session.detach_block", block_id=old)
    api(sid, "session.focus_window", window_id=wid)


def to_own_tab(sid, block_id, name):
    made = json.loads(rex("window", "new", name, "-s", sid, "--focus=false", "--json"))
    api(sid, "session.move_block", block_id=block_id, anchor_block_id=made["block_ids"][0])
    rex("block", "close", made["block_ids"][0])


def typing(block_id, marker=r"^[❯›]\xa0?"):
    """True when the block's prompt holds text someone typed and has not sent. A harness's own suggestion is styled
    (it starts with an escape sequence), typed text is not; a prompt this doesn't recognise reads as empty."""
    lines = [l for l in rex("block", "capture", "-b", block_id, "--format=vt", "--trim").splitlines()[-12:] if re.match(marker, l)]
    return bool(lines) and bool(re.match(marker + r" ?(?!\x1b)\S", lines[-1]))


# Seconds between typed text and its Enter, by the app Rex's status names. Codex reads an Enter that comes within about
# 120 ms of a burst of input as a newline, so the text would sit unsent in its composer. Claude submits at once.
SUBMIT_PAUSE = {"codex": 0.3}


def type_into(block_id, text, app=""):
    """Type text into the block and submit it; app (Rex's status name for what runs there) picks the pause before Enter."""
    rex("send", "-b", block_id, text)
    time.sleep(SUBMIT_PAUSE.get((app or "").lower(), 0))
    rex("send-key", "-b", block_id, "enter")


def focus(sid, block_id):
    api(sid, "session.focus_block", block_id=block_id)
