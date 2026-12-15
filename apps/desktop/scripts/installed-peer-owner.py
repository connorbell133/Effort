#!/usr/bin/env python3
"""Engine executable stand-in for the installed peer proof (EFT-231).

Clients run it exactly as they run an installed engine executable. `serve --connect` and `serve --connect-only` attach
to the staged serve.sock, starting the independent Python peer for `--connect`, and relay bytes without reading them.
Every other command is a private engine helper the peer does not provide: it is recorded and refused, so the proof can
count helper invocations. The staged copy reads its contract from `contract/` beside it.
"""
import fcntl
import json
import os
import signal
from pathlib import Path
import socket
import stat
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent
CONTRACT = ROOT / "contract"


def record(state, name, value):
    with (state / name).open("a") as evidence:
        evidence.write(json.dumps(value) + "\n")


def attach(address):
    try:
        bits = address.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISSOCK(bits.st_mode) or bits.st_uid != os.getuid():
        raise RuntimeError("Refusing a socket this fixture did not create")
    client = socket.socket(socket.AF_UNIX)
    try:
        client.connect(str(address))
    except (ConnectionRefusedError, FileNotFoundError):
        client.close()
        return None
    return client


def replace(state, address):
    """A deliberate restart under the startup lock, so a reconnecting client cannot start a competing owner first."""
    info = state / "owner.json"
    pid = json.loads(info.read_text())["pid"]
    os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        time.sleep(0.025)
    else:
        raise RuntimeError("The previous peer did not stop")
    address.unlink(missing_ok=True)
    info.unlink()
    record(state, "stops.jsonl", {"pid": pid})


def connect(state, address, mode):
    with (state / "owner.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if os.environ.get("EFFORT_PEER_RESTART") == "1":
            replace(state, address)
        connected = attach(address)
        if connected is not None:
            return connected
        if mode == "--connect-only":
            raise RuntimeError("No engine owner is listening")
        address.unlink(missing_ok=True)
        command = [sys.executable, str(CONTRACT / "peers/peer.py"), "--contract", str(CONTRACT), "server",
                   "--socket", str(address), "--state", str(state / "receipt.json"),
                   "--audit", str(state / "requests.jsonl")]
        if os.environ.get("EFFORT_PEER_START_DOWN") == "1":
            command.append("--start-down")
        if os.environ.get("EFFORT_PEER_AMBIGUOUS_TOUCH") == "1":
            command.append("--ambiguous-touch")
        with (state / "peer.log").open("ab") as log:
            owner = subprocess.Popen(command, stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                                     start_new_session=True)
        deadline = time.monotonic() + 8
        try:
            while owner.poll() is None and time.monotonic() < deadline:
                connected = attach(address)
                if connected is not None:
                    (state / "owner.json").write_text(json.dumps({"pid": owner.pid}) + "\n")
                    record(state, "starts.jsonl", {"pid": owner.pid, "startDown": "--start-down" in command,
                                                   "ambiguousTouch": "--ambiguous-touch" in command})
                    return connected
                time.sleep(0.025)
            raise RuntimeError("The independent peer did not open its socket")
        except BaseException:
            if owner.poll() is None:
                owner.terminate()
                owner.wait(timeout=5)
            raise


def bridge(connection):
    def forward_stdin():
        try:
            while chunk := os.read(0, 65536):
                connection.sendall(chunk)
            connection.shutdown(socket.SHUT_WR)
        except OSError:
            return

    threading.Thread(target=forward_stdin, daemon=True).start()
    with connection:
        try:
            while chunk := connection.recv(65536):
                pending = memoryview(chunk)
                while pending:
                    pending = pending[os.write(1, pending):]
        except (BrokenPipeError, ConnectionResetError):
            return


def main():
    state = Path(os.environ["REX_EFFORT_STATE"]).resolve(strict=True)
    address = state / "serve.sock"
    args = sys.argv[1:]
    record(state, "invocations.jsonl", {"args": args, "pid": os.getpid(), "parent": os.getppid()})
    if args not in (["serve", "--connect"], ["serve", "--connect-only"]):
        print("The independent peer provides no private engine helper: " + " ".join(args[:1]), file=sys.stderr)
        return 1
    bridge(connect(state, address, args[1]))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
