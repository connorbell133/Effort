"""rex-effort serve: one long-lived link to Rex and the model of every session in memory, spoken to in JSON lines (the
protocol: README). It is the engine: it nudges, notifies, requests proofs and auto-detaches for each effort no Board acts
for, and it alone polls GitHub.

One serve per Mac: the first one listens on a Unix socket; a `rex-effort serve` started while one listens only relays
its stdin / stdout to it. `serve --daemon` (launchd, `serve --install`) keeps one running with the app closed."""
import copy
import faulthandler
import fcntl
import glob
import itertools
import json
import os
import queue
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait

from . import burst, effort, gitinfo, rexapi

LINK_LUA = os.path.join(os.path.dirname(__file__), "link.lua")
RETRY = 0.5  # seconds between link restarts: a killed link is back well inside 2 s


class Link:
    """One `rex do --all link.lua` child: requests go out over a FIFO, answers and events come back on its stdout.
    Started again whenever it exits (the Rex server restarted, or someone killed it)."""

    def __init__(self, on_event=lambda e: None, on_state=lambda up: None, argv=None):
        self.on_event, self.on_state = on_event, on_state
        self.argv = argv or [rexapi.REX, "do", "--all", LINK_LUA]
        self.ids = itertools.count(1)
        self.pending = {}  # request id -> [threading.Event, answer]
        self.lock = threading.Lock()
        self.proc = self.fifo = None
        self.closed = False

    @property
    def up(self):
        return self.fifo is not None

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()
        return self

    def run(self):
        while not self.closed:
            try:
                self.once()
            except Exception as e:
                print(f"rex-effort serve: link: {e}", file=sys.stderr)
            if not self.closed:
                time.sleep(RETRY)

    def once(self):
        tmp = tempfile.mkdtemp(prefix="rex-effort-link-")
        path = os.path.join(tmp, "in")
        os.mkfifo(path, 0o600)
        env = {k: v for k, v in os.environ.items() if k not in ("REX_BLOCK", "REX_SESSION")}
        args = json.dumps({"fifo": path, "snap": rexapi.SNAP})
        p = self.proc = subprocess.Popen(self.argv + ["--args", args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                         stdin=subprocess.DEVNULL, env=env, text=True)
        try:
            fifo = open_writer(path, p)
            if fifo is None:
                return
            with self.lock:
                self.fifo = fifo
            self.on_state(True)
            for line in p.stdout:
                self.dispatch(line)
        finally:
            with self.lock:
                fifo, self.fifo = self.fifo, None
                waiting, self.pending = self.pending, {}
            for slot in waiting.values():
                slot[1] = {"error": "Rex link down"}
                slot[0].set()
            if fifo:
                try:
                    fifo.close()
                except OSError:  # its reader is gone: the buffered line had nowhere to go
                    pass
                self.on_state(False)
            stop(p)
            p.stdout.close()
            shutil.rmtree(tmp, ignore_errors=True)

    def dispatch(self, line):
        try:
            msg = json.loads(line)
        except ValueError:
            return
        if "event" in msg:
            self.on_event(msg)
            return
        with self.lock:
            slot = self.pending.pop(msg.get("id"), None)
        if slot:
            slot[1] = msg
            slot[0].set()

    def request(self, op, timeout=10, **params):
        """What link.lua answers to op (see its header); raises RuntimeError with Rex's error, or when the link is down."""
        rid = next(self.ids)
        slot = [threading.Event(), None]
        with self.lock:
            if self.fifo is None:
                raise RuntimeError("Rex link down")
            self.pending[rid] = slot
            try:
                self.fifo.write(json.dumps({"id": rid, "op": op, **params}) + "\n")
                self.fifo.flush()
            except OSError as e:
                self.pending.pop(rid, None)
                raise RuntimeError(f"Rex link: {e}")
        if not slot[0].wait(timeout):
            with self.lock:
                self.pending.pop(rid, None)
            raise RuntimeError(f"Rex link: no answer to {op} in {timeout} s")
        if "error" in slot[1]:
            raise RuntimeError(slot[1]["error"])
        return slot[1].get("result")

    def close(self):
        self.closed = True
        if self.proc:
            stop(self.proc)


def open_writer(path, p, wait=5.0):
    """The FIFO's write end, once link.lua's `cat` has opened it; None if the link exited first or never opened it."""
    end = time.monotonic() + wait
    while time.monotonic() < end and p.poll() is None:
        try:
            fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK)
        except OSError:  # ENXIO: no reader yet
            time.sleep(0.01)
            continue
        os.set_blocking(fd, True)
        return os.fdopen(fd, "w")
    return None


def stop(p):
    if p.poll() is None:
        p.terminate()
        try:
            p.wait(2)
        except subprocess.TimeoutExpired:
            p.kill()



# ---------- the model ----------

LAYOUT = {"block_created", "block_closed", "block_label_changed", "window_created", "window_closed", "window_label_changed",
          "session_view_changed"}
SESSIONS = {"session_created", "session_destroyed", "session_label_changed"}
DEEP = {"terminal.process_changed", "terminal.pwd_changed", "terminal.child_exited"}  # its folder or role may change
TICK = 1.0     # seconds between looks at the config and state files, and due polls
FULL = 600     # seconds between full PR lists; the open PRs are asked every pr_poll_seconds


def patches(name, old, new):
    """What changed between two EffortHomes, as the patches the app applies: {effort, block, fields} per block that
    changed, {effort, prs} for the PR list, {effort, fields} for the rest; {effort, home} when blocks came or went."""
    if old is None or [b["id"] for b in old["blocks"]] != [b["id"] for b in new["blocks"]]:
        return [{"effort": name, "home": new}]
    out = []
    for o, n in zip(old["blocks"], new["blocks"]):
        f = {k: v for k, v in n.items() if o.get(k) != v}
        if f:
            out.append({"effort": name, "block": n["id"], "fields": f})
    if old["prs"] != new["prs"]:
        out.append({"effort": name, "prs": new["prs"]})
    rest = {k: v for k, v in new.items() if k not in ("blocks", "prs") and old.get(k) != v}
    if rest and (out or set(rest) - {"at"}):  # a new stamp alone is no news
        out.append({"effort": name, "fields": rest})
    return out


class Live:
    """One live Rex session in the model: its blocks (patched per event), its last collect, EffortHome and summary, and
    its PRs from the poller. update() runs in one thread at a time per session."""

    def __init__(self, model, cfg, sid):
        self.model, self.cfg, self.sid = model, cfg, sid
        self.view, self.d, self.home, self.summary, self.problems = {}, None, None, None, []
        self.want = self.prs = self.prs_at = self.prs_error = None
        self.memo = {"full": FULL}
        self.poked = False
        self.layout, self.full, self.ids, self.running = True, True, set(), False
        self.mu = threading.Lock()
        self.ready = threading.Event()
        self.lock = None  # effort.engine's, while serve acts for this effort
        self.detach_memo = {"known": None, "first": {}}
        self.synced = time.time()
        self.state_mtime = mtime(cfg["state"])
        self.actions_mtime = mtime(effort.actions_path(cfg))
        self.acted = False  # the action log grew: the home again, from the last collect

    def engine(self):
        if "_path" not in self.cfg:
            return False  # a plain session: nothing to act on
        if self.lock is None:
            self.lock = effort.engine(self.cfg, "serve")
        return self.lock is not None

    def release(self):
        if self.lock:
            self.lock.close()
            self.lock = None

    def mark(self, layout=False, full=False, ids=(), acted=False):
        with self.mu:
            self.layout |= layout
            self.full |= full
            self.ids |= set(ids)
            self.acted |= acted
            if self.running:
                return
            self.running = True
        self.model.pool.submit(self.update)

    def update(self):
        while True:
            with self.mu:
                layout, full, ids, acted = self.layout, self.full, self.ids, self.acted
                self.layout = self.full = self.acted = False
                self.ids = set()
                if not (layout or full or ids or acted):
                    self.running = False
                    return
            try:
                self.step(layout, full, ids)
            except (Exception, SystemExit) as e:
                print(f"rex-effort serve: {self.cfg['name']}: {str(e).strip()[-300:]}", file=sys.stderr)
            finally:
                self.ready.set()

    def fetch(self, *args):
        """collect's gitinfo.prs: the poller's last answer. New arguments (a new burst branch) ask the poller at once."""
        key = json.dumps([sorted(args[0]), *args[1:4], sorted(args[4]), sorted(args[6])])
        with self.mu:
            if key != (self.want or {}).get("key"):
                self.want = {"key": key, "args": args}
                self.poked = True
                self.model.wake.set()
            if self.prs_at:
                args[5]["at"] = self.prs_at
            if self.prs_error:
                args[5]["stale"] = self.prs_error
            return copy.deepcopy(self.prs or [])

    def step(self, layout, full, ids):
        cfg, m = self.cfg, (self.cfg["ask_marker"], self.cfg["done_marker"], self.cfg["typing_marker"])
        acts = self.engine()
        before = {b["id"]: b.get("done") for b in (self.d or {}).get("blocks", [])}
        if not (layout or full or ids) and self.d is not None:  # only the action log grew: no Rex, git or GitHub
            at = self.d["at"]  # nothing was collected
            d = effort.patch_blocks(cfg, self.d, [dict(b) for b in self.d["blocks"]], effort.load_state(cfg), write=acts)
            d["at"] = at
            if acts:  # a signal recorded: the orchestrator is told now, not at the next Rex event
                effort.notify(cfg, d["agent_blocks"])
            self.after(d, before)
            self.publish(effort.home(cfg, d))
            return
        if layout or self.d is None:
            self.view, bl = rexapi.blocks(self.sid, *m)
            full = True
        else:
            bl = [dict(b) for b in self.d["blocks"]]
            for bid in ids:
                _, one = rexapi.blocks(self.sid, *m, only=bid, view=self.view)
                at = next((i for i, b in enumerate(bl) if b["id"] == bid), None)
                if not one or at is None:  # closed, or made before its block_created reached us
                    self.view, bl = rexapi.blocks(self.sid, *m)
                    full = True
                    break
                bl[at] = one[0]
        effort.roles(cfg, bl)
        if full:
            d = effort.collect(cfg, dry=not acts, sid=self.sid, bl=bl, prs=self.fetch)
        else:
            d = effort.patch_blocks(cfg, self.d, bl, effort.load_state(cfg), write=acts)
            if acts:
                effort.notify(cfg, d["agent_blocks"])
                effort.nudge(cfg, d["agent_blocks"], d["conf"])
        if acts:
            for b, err in effort.auto_detach(cfg, self.sid, bl, self.detach_memo):
                print(f"rex-effort serve: detached {b['name']}" + (f": {err}" if err else ""), file=sys.stderr)
        self.after(d, before)
        home = effort.home(cfg, d)
        if full and "_path" in cfg:
            try:
                self.problems = effort.doctor(cfg, self.model.labels(), bl, others=False) + ([d["prs_stale"]] if d.get("prs_stale") else [])
            except (Exception, SystemExit) as e:
                self.problems = [f"doctor failed: {str(e).strip()[-200:]}"]
        self.publish(home)
        summary = effort.summary(cfg, True, d, self.problems)
        if summary != self.summary:
            self.summary = summary
            self.model.push({"patch": {"summary": summary}})

    def after(self, d, before):
        if any(b["role"] == "agent" and b.get("done") and b["done"] != before.get(b["id"]) for b in d["blocks"]):
            self.poke()  # a burst says DONE: its PR's checks matter now
        d["engine"] = effort.engine_of(self.cfg)
        self.d = d

    def publish(self, home):
        old, self.home = self.home, home
        for p in patches(self.cfg["name"], old, home):
            self.model.push({"patch": p})

    def poke(self):
        self.poked = True
        self.model.wake.set()

    def poll(self):
        """Ask GitHub once (the poller thread), then recompute."""
        with self.mu:
            want, self.poked = self.want, False
        if not want:
            return
        a = want["args"]
        try:
            prs = gitinfo.prs(*a[:5], None, a[6], memo=self.memo)
            with self.mu:
                self.prs, self.prs_at, self.prs_error = prs, time.time(), None
        except Exception as e:
            with self.mu:
                age = f"{int(time.time() - self.prs_at) // 60}m ago" if self.prs_at else "never"
                self.prs_error = f"PRs from {age}: {str(e).strip()[:120]}"
        self.mark(full=True)


def mtime(path):
    try:
        return os.stat(path).st_mtime_ns
    except OSError:
        return None


class Model:
    """Every live Rex session, kept up to date by Rex events, file changes and one GitHub poller."""

    def __init__(self, push=lambda msg: None):
        self.push = push
        self.lives = {}  # session id -> Live
        self.offline = []  # effort configs whose session is not live
        self.plain = []  # labels of live sessions with no effort config: not modelled
        self.pool = ThreadPoolExecutor(8)
        self.wake = threading.Event()
        self.mu = threading.Lock()
        self.closed = False
        self.files = None
        self.synced = threading.Event()
        self.thread = None

    def start(self):
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()
        return self

    def labels(self):
        return {lv.cfg["session"] for lv in self.lives.values()} | set(self.plain)

    def configs(self):
        return sorted(glob.glob(os.path.join(effort.CONFIG_DIR, "*.json"))) + [burst.GLOBAL]

    def sync(self):
        """Sessions and configs: a Live per live session (its effort's config, else the plain session's), the rest
        offline. Changed configs recompute their session."""
        ss = rexapi.sessions()
        cfgs = []
        for path in sorted(glob.glob(os.path.join(effort.CONFIG_DIR, "*.json"))):
            try:
                cfgs.append(effort.load(path))
            except (ValueError, OSError):
                continue  # doctor reports an unreadable config
        by_session = {c["session"]: c for c in cfgs}
        with self.mu:
            live = {}
            # Only efforts: a plain session's board is asked for rarely, and Rex answers the link one call at a time
            self.plain = [s["label"] for s in ss if s["label"] not in by_session]
            for s in ss:
                cfg = by_session.get(s["label"])
                if cfg is None:
                    continue
                lv = self.lives.get(s["session_id"])
                if lv is None:
                    lv = Live(self, cfg, s["session_id"])
                elif lv.cfg != cfg:
                    lv.release()
                    lv.cfg = cfg
                    lv.mark(full=True)
                live[s["session_id"]] = lv
            for sid, lv in self.lives.items():
                if sid not in live:
                    lv.release()
                    self.push({"patch": {"summary": effort.summary(lv.cfg, False)}})
            fresh = [lv for sid, lv in live.items() if sid not in self.lives]
            self.lives = live
            self.offline = [c for c in cfgs if c["session"] not in {s["label"] for s in ss}]
        for lv in fresh:
            lv.mark(layout=True, full=True)
        self.synced.set()

    def loop(self):
        while not self.closed:
            try:
                files = [(p, mtime(p)) for p in self.configs()]
                if files != self.files:
                    self.sync()
                    self.files = files  # only once it worked: the link may not be up yet
                now = time.time()
                for lv in list(self.lives.values()):
                    st = mtime(lv.cfg["state"])
                    if st != lv.state_mtime:  # a burst, a hold, a transcript recorded, a nudge counted
                        lv.state_mtime = st
                        lv.mark(full=True)
                    at = mtime(effort.actions_path(lv.cfg))
                    if at != lv.actions_mtime:  # an action recorded, by whoever: its card
                        lv.actions_mtime = at
                        lv.mark(acted=True)
                    if now - lv.synced >= lv.cfg["interval"]:  # what no event says: time passing (nudge_after), screens
                        lv.synced = now
                        lv.mark(layout=True, full=True)
                    if lv.want and (lv.poked or now - (lv.prs_at or 0) >= lv.cfg["pr_poll_seconds"]):
                        lv.poll()
            except Exception as e:
                print(f"rex-effort serve: {str(e).strip()[-300:]}", file=sys.stderr)
            self.wake.wait(TICK)
            self.wake.clear()

    def event(self, e):
        name, sid, bid = e.get("event"), e.get("session"), e.get("block")
        lv = self.lives.get(sid)
        if name in SESSIONS or (sid and lv is None):
            self.files = None  # sync on the next tick
            self.wake.set()
        if lv is None:
            return
        if name in LAYOUT or not bid:
            lv.mark(layout=True, full=True)
        else:
            lv.mark(full=name in DEEP, ids=[bid])

    def resync(self):
        """Sessions, then every session's blocks, again."""
        self.files = None
        for lv in list(self.lives.values()):
            lv.mark(layout=True, full=True)
        self.wake.set()

    def find(self, name):
        for lv in list(self.lives.values()):
            if name in (lv.cfg["name"], lv.cfg["session"], lv.sid):
                return lv
        return None

    def board(self, name, wait=15):
        """The effort's EffortHome from memory (empty for an effort whose session is gone); None for a session with no
        effort config (the process path answers)."""
        self.synced.wait(wait)
        lv = self.find(name)
        if lv is None:
            cfg = next((c for c in self.offline if name in (c["name"], c["session"])), None)
            return effort.closed_home(cfg) if cfg else None
        if not lv.ready.wait(wait) or lv.home is None:
            raise RuntimeError(f"{name}: no board yet")
        return lv.home

    def portfolio(self, wait=15):
        """EffortSummary[] from memory, in `portfolio --json`'s order: effort configs, then plain live sessions."""
        self.synced.wait(wait)
        lives = list(self.lives.values())
        for lv in lives:
            lv.ready.wait(wait)
        out = [(lv.cfg["_path"], lv.summary or effort.summary(lv.cfg, True)) for lv in lives if "_path" in lv.cfg]
        out += [(c["_path"], effort.summary(c, False, problems=effort.doctor(c, self.labels(), [], others=False))) for c in self.offline]
        return [s for _, s in sorted(out, key=lambda x: x[0])] + [effort.summary(effort.load(label), True) for label in self.plain]

    def close(self):
        self.closed = True
        self.wake.set()
        if self.thread:
            self.thread.join(5)
        self.pool.shutdown(wait=True, cancel_futures=True)
        for lv in self.lives.values():
            lv.release()


MODEL = None  # the Model, in the process that serves


def board(q):
    if MODEL:
        home = MODEL.board(q["effort"])
        if home is not None:
            return home
    cfg = effort.load(q["effort"])
    return effort.home(cfg, effort.collect(cfg, dry=True))


def archived(q):
    cfg = effort.load(q["effort"])
    lv = MODEL and MODEL.find(cfg["session"])
    if lv and lv.d:
        return effort.archived(cfg, {b["id"] for b in lv.d["blocks"]})
    sid, _ = rexapi.locate(cfg["session"])
    return effort.archived(cfg, rexapi.live_ids(sid))


def poll(q):
    """Ask GitHub now: the app's window got focus, or the human clicked merge. One effort, or every one."""
    for lv in list(MODEL.lives.values()) if MODEL else ():
        if not q.get("effort") or q["effort"] in (lv.cfg["name"], lv.cfg["session"]):
            lv.poke()
    return {"ok": True}


def ping(q):
    out = {"link": rexapi.LINK.up}
    if MODEL:
        out["engine"] = sorted(lv.cfg["name"] for lv in MODEL.lives.values() if lv.lock)
    return out


OPS = {
    "ping": ping,
    "call": lambda q: rexapi.LINK.request("call", method=q["method"], args=q.get("args") or {}),
    "block": lambda q: rexapi.LINK.request("block", block=q["block"], method=q["method"], args=q.get("args") or {}),
    "snap": lambda q: rexapi.LINK.request("snap", args=q.get("args") or {}),
    "screen": lambda q: rexapi.LINK.request("screen", block=q["block"], bytes=int(q.get("bytes") or 65536)),
    "board": board,
    "portfolio": lambda q: MODEL.portfolio() if MODEL else effort.portfolio(),
    "handoff": lambda q: effort.handoff_json(effort.load(q["effort"])),
    "archived": archived,
    "poll": poll,
}


def answer(q):
    """The reply to one request line: {"id", "result"} or {"id", "error"}."""
    op = OPS.get(q.get("op"))
    if not op:
        return {"id": q.get("id"), "error": f"unknown op {q.get('op')!r}"}
    try:
        return {"id": q.get("id"), "result": op(q)}
    except (Exception, SystemExit) as e:  # effort and rexapi exit on a missing session or effort
        return {"id": q.get("id"), "error": str(e) or type(e).__name__}


# ---------- one serve per Mac: the socket, the relay, the daemon ----------

def sock_path():
    return os.path.join(effort.STATE_DIR, "serve.sock")


def connect():
    """A connection to the serve that listens, or None."""
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(sock_path())
        return s
    except OSError:
        s.close()
        return None


def relay(conn, stdin, stdout):
    """Copy stdin to the serve that listens and its lines back to stdout, until either side closes."""
    def up():
        try:
            for line in stdin:
                conn.sendall(line.encode())
        except OSError:
            pass
        try:
            conn.shutdown(socket.SHUT_WR)
        except OSError:
            pass
    threading.Thread(target=up, daemon=True).start()
    with conn.makefile("r", encoding="utf-8") as f:
        for line in f:
            stdout.write(line)
            stdout.flush()
    conn.close()


class Clients:
    """Everyone the serve talks to: its own stdin / stdout and each socket connection. Answers go to the asker,
    events, link state and patches to all. Each has its own writer thread: one that stops reading never stalls serve,
    and one that falls BACKLOG lines behind is dropped (closed: the app reconnects and resyncs)."""
    BACKLOG = 10000

    def __init__(self):
        self.mu = threading.Lock()
        self.all = {}  # key -> queue of lines
        self.writers = {}  # key -> its writer thread
        self.closers = {}  # key -> what closes its connection
        self.pool = ThreadPoolExecutor(8)
        self.up = False

    def add(self, write, close=lambda: None):
        key, q = object(), queue.Queue(self.BACKLOG)

        def drain():
            while True:
                line = q.get()
                if line is None:
                    break
                try:
                    write(line)
                except (OSError, ValueError):
                    break
            self.drop(key)
            close()
        t = threading.Thread(target=drain, daemon=True)
        with self.mu:
            self.all[key] = q
            self.writers[key] = t
            self.closers[key] = close
        t.start()
        return key

    def finish(self, key, wait=1.0):
        """Drop a client once what was queued for it is written (or wait seconds passed)."""
        t = self.writers.get(key)
        self.drop(key)
        if t:
            t.join(wait)

    def drop(self, key):
        with self.mu:
            q = self.all.pop(key, None)
            close = self.closers.pop(key, None)
        if q is not None:
            try:
                q.put_nowait(None)
            except queue.Full:  # its writer is stuck in a write: closing the connection ends it with an error
                close()
        return q

    def send(self, key, msg):
        line = json.dumps(msg, default=str) + "\n"
        with self.mu:
            q = self.all.get(key)
        if q is None:
            return
        try:
            q.put_nowait(line)
        except queue.Full:
            print("rex-effort serve: a client stopped reading; dropped", file=sys.stderr)
            self.drop(key)

    def broadcast(self, msg):
        if "link" in msg:
            self.up = msg["link"] == "up"
        for key in list(self.all):
            self.send(key, msg)

    def serve(self, key, lines):
        """Answer each request line; the answers still being made when lines end."""
        pending = []
        for line in lines:
            try:
                q = json.loads(line)
            except ValueError:
                self.send(key, {"error": "not JSON"})
                continue
            if isinstance(q, dict):
                pending = [f for f in pending if not f.done()] + [self.pool.submit(lambda q=q: self.send(key, answer(q)))]
        return pending


def listen(clients, srv):
    while True:
        try:
            conn, _ = srv.accept()
        except OSError:
            return

        def one(conn=conn):
            f = conn.makefile("rw", encoding="utf-8")

            def write(line):
                f.write(line)
                f.flush()

            def close():
                try:
                    conn.shutdown(socket.SHUT_RDWR)  # also ends the reader below
                except OSError:
                    pass
            key = clients.add(write, close)
            if clients.up:
                clients.send(key, {"link": "up"})
            try:  # a relay closes its side after its last request: its answers still go out
                wait(clients.serve(key, f), timeout=60)
            except OSError:
                pass
            finally:
                clients.finish(key)
                try:
                    f.close()
                except OSError:  # its peer went first: nothing to flush to
                    pass
                conn.close()
        threading.Thread(target=one, daemon=True).start()


def alive():
    """True while a rex-effort serve runs on this Mac (it holds serve.lock from start to exit): a Board must not act."""
    try:
        f = open(os.path.join(effort.STATE_DIR, "serve.lock"))
    except OSError:
        return False
    with f:
        try:
            fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except OSError:
            return True
        return False


def lead(wait):
    """The lock that makes this process the one serve; None when another holds it (after wait seconds)."""
    os.makedirs(effort.STATE_DIR, exist_ok=True)
    f = open(os.path.join(effort.STATE_DIR, "serve.lock"), "a+")
    end = time.monotonic() + wait
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except OSError:
            if time.monotonic() >= end:
                f.close()
                return None
            time.sleep(0.2)


def main(stdin=sys.stdin, stdout=sys.stdout, link=None, daemon=False, model=True):
    """Serve stdin / stdout (the Mac app); daemon: no stdin, serve the socket until killed. When another serve listens,
    relay to it instead; when one is starting, wait for it."""
    global MODEL
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # through the finally below: the link child goes too
        faulthandler.register(signal.SIGUSR1, all_threads=True)  # kill -USR1: every thread's stack on stderr (serve.log)
    os.environ.pop("REX_BLOCK", None)  # serve is not a block: locate() must not take its starter's session for "here"
    os.environ.pop("REX_SESSION", None)
    held = None
    while held is None:
        conn = None if daemon else connect()
        if conn:
            return relay(conn, stdin, stdout)
        held = lead(float("inf") if daemon else 2.0)
    clients = Clients()
    me = None if daemon else clients.add(lambda line: (stdout.write(line), stdout.flush()))
    path = sock_path()
    try:
        os.unlink(path)
    except OSError:
        pass
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    mask = os.umask(0o177)  # the socket is ours alone from the moment it exists
    try:
        srv.bind(path)
    finally:
        os.umask(mask)
    srv.listen()
    threading.Thread(target=listen, args=(clients, srv), daemon=True).start()
    MODEL = Model(clients.broadcast) if model else None
    def state(up):
        clients.broadcast({"link": "up" if up else "down"})
        if up and MODEL:  # back after a Rex restart: what happened meanwhile
            MODEL.resync()
    rexapi.LINK = link or Link(on_event=lambda e: (clients.broadcast({"event": e}), MODEL and MODEL.event(e)),
                               on_state=state).start()
    if getattr(rexapi.LINK, "up", False):
        clients.up = True
    if MODEL:
        MODEL.start()
    try:
        if daemon:
            threading.Event().wait()
        else:
            clients.serve(me, stdin)
    finally:
        srv.close()
        try:
            os.unlink(path)
        except OSError:
            pass
        if MODEL:
            MODEL.close()
            MODEL = None
        rexapi.LINK.close()
        clients.pool.shutdown(wait=False, cancel_futures=True)
        if me:
            clients.finish(me)
        held.close()


# ---------- launchd: one serve with the app closed ----------

LABEL = "com.rex-effort.serve"


def plist_path():
    return os.path.expanduser(f"~/Library/LaunchAgents/{LABEL}.plist")


def plist(argv, path_env, log):
    import plistlib
    return plistlib.dumps({"Label": LABEL, "ProgramArguments": argv, "RunAtLoad": True, "KeepAlive": True,
                           "EnvironmentVariables": {"PATH": path_env}, "StandardErrorPath": log, "StandardOutPath": log,
                           "WorkingDirectory": burst.HOME})


def install(remove=False):
    """Write (or remove) the launchd agent that keeps `rex-effort serve --daemon` running, and (un)load it."""
    path, domain = plist_path(), f"gui/{os.getuid()}"
    subprocess.run(["launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True)
    if remove:
        if os.path.exists(path):
            os.unlink(path)
        return f"removed {path}"
    me = os.path.realpath(sys.argv[0])
    argv = [me, "serve", "--daemon"]
    if os.path.exists(os.path.join(burst.HOME, ".env.onepass")):  # LINEAR_API_KEY, as the Board gets it
        argv = [shutil.which("dev-env") or "dev-env", "--"] + argv
    os.makedirs(os.path.dirname(path), exist_ok=True)
    os.makedirs(effort.STATE_DIR, exist_ok=True)
    with open(path, "wb") as f:
        f.write(plist(argv, os.environ.get("PATH", ""), os.path.join(effort.STATE_DIR, "serve.log")))
    r = subprocess.run(["launchctl", "bootstrap", domain, path], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"launchctl bootstrap {path}: {r.stderr.strip()}")
    return f"{path}: rex-effort serve --daemon runs now and at every login"
