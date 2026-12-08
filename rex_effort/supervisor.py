"""Keep a Rex terminal open across agents. Each harness owns the real terminal's foreground process group."""
import contextlib
import errno
import json
import os
import re
import select
import shutil
import signal
import socket
import stat
import subprocess
import termios
import time
from pathlib import Path


def command(argv):
    # The legacy protocol client can also control a block started by the current CLI.
    paths = [f"{k}={os.environ[k]}" for k in ("REX_EFFORT_HOME", "REX_EFFORT_STATE") if k in os.environ]
    entry = Path(__file__).resolve().parents[1] / "bin/rex-effort"
    cmd = [str(entry), "supervise", "--", *argv]
    return ["/usr/bin/env", *paths, *cmd] if paths else cmd


def address(bid, create=False):
    if not re.fullmatch(r"block:[\w-]{1,64}", bid):
        raise ValueError("expected a Rex block ID")
    root = Path(f"/tmp/rex-effort-{os.getuid()}")
    if create:
        root.mkdir(mode=0o700, exist_ok=True)
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError(f"{root} must be a private directory owned by this user")
    return str(root / bid)


def send(conn, data):
    conn.sendall(json.dumps(data).encode() + b"\n")


def receive(conn):
    with conn.makefile("rb") as reader:
        line = reader.readline(2 * 1024 * 1024)
    if not line.endswith(b"\n"):
        raise ValueError("incomplete supervisor request")
    return json.loads(line)


@contextlib.contextmanager
def connect(bid):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(10)
        conn.connect(address(bid))
        yield conn


def running(bid):
    """True/False: supervised child running/exited. None: a direct-command block."""
    try:
        with connect(bid) as f:
            send(f, "status")
            return receive(f)["running"]
    except (FileNotFoundError, ConnectionRefusedError):
        return None


def available(bid):
    return running(bid) is not None


def replace(bid, argv, verify_callback, commit_callback=None, decision=None):
    """Verify on the real terminal. With a durable decision, the saved generation decides even if the caller dies."""
    if (commit_callback is None) != (decision is None):
        raise ValueError("commit_callback and decision are used together")
    with connect(bid) as conn:
        send(conn, {"argv": argv, "decision": decision})
        trial = receive(conn)
        if not trial.get("started"):
            raise RuntimeError(trial.get("error", "could not start harness"))
        ok = False
        try:
            ok = bool(verify_callback())
            if ok and decision is not None:
                send(conn, "prepare")
                ok = False
                ready = receive(conn)
                if ready.get("prepared"):
                    commit_callback()
                    ok = True
                else:
                    raise RuntimeError("new harness exited before commit")
        finally:
            send(conn, "commit" if ok else "rollback")
            result = receive(conn)
        if not result.get("committed"):
            raise RuntimeError(result.get("error", "new harness exited or failed its startup check"))


def child_terminal():
    os.setpgid(0, 0)
    os.tcsetpgrp(0, os.getpgrp())
    for sig in (signal.SIGTTOU, signal.SIGTTIN, signal.SIGTSTP, signal.SIGINT, signal.SIGQUIT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.SIG_DFL)


def group(proc, sig):
    if proc and proc.poll() is None:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, sig)


def stop(proc):
    if proc and proc.poll() is None:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGSTOP)
        # Consume our stop before resuming: the next SIGCHLD is otherwise mistaken for the user pressing Ctrl-Z.
        _, status = os.waitpid(proc.pid, os.WUNTRACED)
        if not os.WIFSTOPPED(status):
            proc.returncode = os.waitstatus_to_exitcode(status)


def end(proc):
    if proc and proc.poll() is None:
        group(proc, signal.SIGCONT)
        group(proc, signal.SIGTERM)
        try:
            proc.wait(2)
        except subprocess.TimeoutExpired:
            group(proc, signal.SIGKILL)
            proc.wait()


def supervise(argv):
    if not argv:
        raise SystemExit("usage: rex-effort supervise -- COMMAND [ARG ...]")
    bid = os.environ.get("REX_BLOCK", "")
    path = address(bid, create=True)
    base = termios.tcgetattr(0)
    for sig in (signal.SIGTTOU, signal.SIGTTIN, signal.SIGTSTP, signal.SIGINT, signal.SIGQUIT):
        signal.signal(sig, signal.SIG_IGN)

    exiting = False

    def exit_supervisor(_sig, _frame):
        nonlocal exiting
        exiting = True

    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, exit_supervisor)

    def foreground(pgid, modes):
        os.tcsetpgrp(0, pgid)
        termios.tcsetattr(0, termios.TCSANOW, modes)

    def start(args):
        foreground(os.getpgrp(), base)
        return subprocess.Popen(args, preexec_fn=child_terminal)

    def restart_prompt():
        foreground(os.getpgrp(), base)
        print("\rHarness exited. Press Enter to restart it, or use rex-effort switch.", flush=True)

    def resume(proc, modes, redraw=False):
        foreground(proc.pid, modes)
        group(proc, signal.SIGCONT)
        group(proc, signal.SIGWINCH)
        if redraw:
            # A retiring TUI may have erased the frame. Diff renderers repaint fully only after a real size change.
            size = termios.tcgetwinsize(0)
            if min(size) > 1:
                narrow = (size[0], size[1] - 1)
                termios.tcsetwinsize(0, narrow)
                try:
                    time.sleep(.08)
                finally:
                    if termios.tcgetwinsize(0) == narrow:
                        termios.tcsetwinsize(0, size)

    def status(f, proc):
        send(f, {"running": bool(proc and proc.poll() is None)})

    def next_request(conn, candidate, deadline=None):
        while not exiting:
            timeout = max(0, deadline - time.monotonic()) if deadline is not None else None
            ready = select.select([conn, server, reader], [], [], timeout)[0]
            if not ready:
                break
            if reader in ready:
                reader.recv(4096)
            if conn in ready:
                try:
                    return receive(conn)
                except (OSError, ValueError):
                    break  # a client that disappeared
            if server in ready:
                with server.accept()[0] as peer:
                    peer.settimeout(2)
                    try:
                        if receive(peer) == "status":
                            status(peer, candidate)
                        else:
                            send(peer, {"error": "another switch is in progress"})
                    except (OSError, ValueError):
                        pass
        return None

    def switch(conn, request):
        nonlocal proc, argv, paused
        args = request.get("argv") if isinstance(request, dict) else request
        decision = request.get("decision") if isinstance(request, dict) else None
        if decision is not None and not (isinstance(decision, list) and len(decision) == 2
                and all(isinstance(x, str) and x for x in decision) and os.path.isabs(decision[0])):
            raise ValueError("expected a state path and generation")
        if not isinstance(args, list) or not args or not all(isinstance(x, str) and "\0" not in x for x in args):
            raise ValueError("expected an argv list")
        if not shutil.which(args[0]):
            raise ValueError(f"cannot execute {args[0]}")
        old_modes = termios.tcgetattr(0)
        old = proc
        if paused is None:
            stop(old)
        candidate = None
        committed = False
        try:
            candidate = start(args)
            send(conn, {"started": True})
            answer = next_request(conn, candidate, time.monotonic() + 60)
            if answer == ("prepare" if decision else "commit"):
                stop(candidate)
                alive = candidate.poll() is None
                if decision:
                    send(conn, {"prepared": alive})
                    # After prepare the writer can still commit. Only its reply or disconnect ends the wait.
                    next_request(conn, candidate)
                    try:
                        with open(decision[0]) as state:
                            committed = alive and json.load(state).get("generation", {}).get(bid) == decision[1]
                    except (OSError, ValueError):
                        committed = False
                else:
                    committed = alive
            if committed:
                new_modes = termios.tcgetattr(0)
                # Give the retiring TUI its terminal while its signal handler restores the screen and tty modes.
                if old and old.poll() is None:
                    foreground(old.pid, old_modes)
                end(old)
                proc, argv, paused = candidate, args, None
                resume(proc, new_modes, redraw=True)
        finally:
            if not committed:
                end(candidate)
                proc = old
                if old and old.poll() is None and paused is None:
                    resume(old, old_modes, redraw=candidate is not None)
                elif paused is None:
                    proc = None
                    restart_prompt()
                else:
                    foreground(os.getpgrp(), base)
        send(conn, {"committed": committed})

    proc, paused = None, None
    reader, writer = socket.socketpair()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server, reader, writer:
        writer.setblocking(False)
        signal.signal(signal.SIGCHLD, lambda *_: None)
        signal.set_wakeup_fd(writer.fileno())
        try:
            server.bind(path)
        except OSError as e:
            if e.errno != errno.EADDRINUSE:
                raise
            if available(bid):
                raise SystemExit("this block already has a supervisor")
            Path(path).unlink(missing_ok=True)
            server.bind(path)
        server.listen()
        try:
            try:
                proc = start(argv)
            except OSError as e:
                print(e, flush=True)
                restart_prompt()
            while not exiting:
                inputs = [server, reader]
                if proc is None or paused is not None:
                    inputs.append(0)
                ready = select.select(inputs, [], [])[0]
                if reader in ready:
                    reader.recv(4096)
                    if proc and proc.poll() is None and paused is None:
                        try:
                            changed = os.waitid(os.P_PID, proc.pid, os.WNOHANG | os.WSTOPPED)
                        except ChildProcessError:
                            changed = None
                        if changed:
                            paused = termios.tcgetattr(0)
                            foreground(os.getpgrp(), base)
                            print("\rHarness suspended. Press Enter to resume.", flush=True)
                    if proc and proc.poll() is not None:
                        proc, paused = None, None
                        restart_prompt()
                if 0 in ready:
                    if not os.read(0, 4096):
                        return
                    if paused is not None:
                        resume(proc, paused)
                        paused = None
                    elif proc is None:
                        try:
                            proc = start(argv)
                        except OSError as e:
                            print(e, flush=True)
                            restart_prompt()
                if server in ready:
                    with server.accept()[0] as conn:
                        conn.settimeout(10)
                        try:
                            request = receive(conn)
                            if request == "status":
                                status(conn, proc)
                            else:
                                switch(conn, request)
                        except (OSError, ValueError, subprocess.SubprocessError) as e:
                            with contextlib.suppress(OSError):
                                send(conn, {"error": str(e)})
        finally:
            Path(path).unlink(missing_ok=True)
            signal.set_wakeup_fd(-1)
            end(proc)
