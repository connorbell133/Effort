"""Codex's app-server daemon, for one thing: start a burst's thread there, so its block can be `codex resume <id>`.

The daemon speaks JSON-RPC over a WebSocket on a Unix socket (~/.codex/app-server-control/app-server-control.sock);
its file permissions are its only auth, so a socket that is not this user's own, in a folder only this user can
write, is never used. A TUI started with `-c` (today's way to set effort) runs its own embedded server, out of the
daemon; a thread made here carries the model, effort and approval settings, and the TUI that resumes it is the
daemon's client, which the Mac app can then send to, steer and answer approvals for (mac-app/src/main/harness/).
Every failure answers None: the burst then starts the TUI the old way.
"""
import base64
import json
import os
import socket
import stat as st
import struct

SOCKET = "~/.codex/app-server-control/app-server-control.sock"
CLIENT = {"name": "rex_effort", "title": "rex-effort", "version": "1"}


def own_socket(path, uid=None):
    """The socket's real path when it is a socket this user owns, in a folder no one else can write; else None."""
    uid = os.getuid() if uid is None else uid
    try:
        real = os.path.realpath(os.path.expanduser(path))
        s, d = os.stat(real), os.stat(os.path.dirname(real))
    except OSError:
        return None
    if not st.S_ISSOCK(s.st_mode) or s.st_uid != uid or d.st_uid != uid or d.st_mode & 0o022:
        return None
    return real


def frame(payload, opcode=1):
    """A masked client frame (RFC 6455)."""
    n = len(payload)
    head = bytes([0x80 | opcode]) + (bytes([0x80 | n]) if n < 126 else
                                     bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else
                                     bytes([0x80 | 127]) + struct.pack(">Q", n))
    mask = os.urandom(4)
    return head + mask + bytes(b ^ mask[i & 3] for i, b in enumerate(payload))


class Conn:
    def __init__(self, sock):
        self.sock, self.buf, self.next = sock, b"", 1

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise OSError("codex app-server closed the connection")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def message(self):
        """The next whole text message (fragments joined; pings answered, close raises)."""
        parts = []
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b1 & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
            op = b0 & 0x0F
            if op == 8:
                raise OSError("codex app-server closed the connection")
            if op == 9:
                self.sock.sendall(frame(data, 10))
            elif op in (0, 1, 2):
                parts.append(data)
                if b0 & 0x80:
                    return b"".join(parts).decode("utf-8", "replace")

    def request(self, method, params=None):
        """Sends a request and answers its result; notifications in between are skipped. An error raises."""
        rid, self.next = self.next, self.next + 1
        self.sock.sendall(frame(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}).encode()))
        while True:
            try:
                m = json.loads(self.message())
            except ValueError:
                continue
            if isinstance(m, dict) and m.get("id") == rid and "method" not in m:
                if m.get("error"):
                    raise OSError(f"codex app-server: {method}: {m['error'].get('message')}")
                return m.get("result")

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def connect(path=SOCKET, timeout=5):
    """An initialized connection to the daemon, or None (not there, not this user's, not answering)."""
    real = own_socket(path)
    if not real:
        return None
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect(real)
        key = base64.b64encode(os.urandom(16)).decode()
        s.sendall(f"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                  f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = s.recv(4096)
            if not chunk:
                raise OSError("closed during handshake")
            head += chunk
        status, rest = head.split(b"\r\n\r\n", 1)
        if not status.startswith(b"HTTP/1.1 101"):
            raise OSError("not a WebSocket")
        c = Conn(s)
        c.buf = rest
        c.request("initialize", {"clientInfo": CLIENT, "capabilities": {"experimentalApi": True, "requestAttestation": False}})
        s.sendall(frame(json.dumps({"jsonrpc": "2.0", "method": "initialized"}).encode()))
        return c
    except (OSError, ValueError):
        s.close()
        return None


def start_thread(cwd, settings, first, model=None, effort=None, path=SOCKET):
    """Starts a thread in cwd with `settings` (thread/start params from the harness's "thread" config), the model and
    effort, and its first turn on `first`: Codex writes no rollout until a turn starts, and `codex resume` needs one.
    {session_id, transcript_path} (as a session record), or None when the daemon can't be used."""
    c = connect(path)
    if not c:
        return None
    try:
        params = {**settings, "cwd": cwd}
        if model:
            params["model"] = model
        if effort:
            params["config"] = {**(params.get("config") or {}), "model_reasoning_effort": effort}
        t = c.request("thread/start", params)["thread"]
        c.request("turn/start", {"threadId": t["id"], "input": [{"type": "text", "text": first, "text_elements": []}]})
        return {"session_id": t["id"], "transcript_path": t.get("path")}
    except (OSError, KeyError, TypeError):
        return None
    finally:
        c.close()


def interrupt(thread_id):
    """Stop a still-running turn of this exact thread when its TUI is retired."""
    c = connect()
    if not c:
        return
    try:
        thread = c.request("thread/read", {"threadId": thread_id, "includeTurns": True})["thread"]
        for turn in reversed(thread.get("turns") or []):
            if turn["status"] == "inProgress":
                c.request("turn/interrupt", {"threadId": thread_id, "turnId": turn["id"]})
                break
    except (OSError, KeyError, TypeError):
        pass  # the turn may have completed or unloaded while its TUI was closing
    finally:
        c.close()
