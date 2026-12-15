// A small client for Codex's app-server daemon: JSON-RPC over a WebSocket on its Unix socket
// (~/.codex/app-server-control/app-server-control.sock). The socket's file permissions are its only auth, so a socket
// that is not this user's own, in a folder only this user can write, is never connected to.
// Connect on use; a drop, a restart or a message it does not know never throws into the app: requests in flight fail,
// the next use connects again.
import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { connect as netConnect, type Socket } from "node:net";
import { dirname, join } from "node:path";

export const daemonSocket = (home: string) => join(process.env.CODEX_HOME || join(home, ".codex"), "app-server-control/app-server-control.sock");

/** The socket's real path, if it is a socket this user owns in a folder no one else can write; else null. */
export async function ownSocket(path: string, uid = process.getuid?.() ?? -1): Promise<string | null> {
  try {
    const real = await realpath(path);
    const [s, d] = await Promise.all([stat(real), stat(dirname(real))]);
    if (!s.isSocket() || s.uid !== uid || d.uid !== uid || d.mode & 0o022) return null;
    return real;
  } catch {
    return null;
  }
}

// --- WebSocket framing (RFC 6455), only what a client needs: masked text out; text, ping and close in ---

export function frame(payload: Buffer, opcode = 1): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, 0x80 | n]) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (n >= 126 && n < 65536) head.set([0x80 | opcode, 0x80 | 126]), head.writeUInt16BE(n, 2);
  else if (n >= 65536) head.set([0x80 | opcode, 0x80 | 127]), head.writeBigUInt64BE(BigInt(n), 2);
  const mask = randomBytes(4);
  const body = Buffer.alloc(n);
  for (let i = 0; i < n; i++) body[i] = payload[i]! ^ mask[i & 3]!;
  return Buffer.concat([head, mask, body]);
}

/** Whole frames off the front of buf: [opcode, payload] each (continuations joined), and what is left over. */
export function unframe(buf: Buffer, partial: { op: number; parts: Buffer[] } | null = null) {
  const out: [number, Buffer][] = [];
  let at = 0;
  for (;;) {
    if (buf.length - at < 2) break;
    const b0 = buf[at]!, b1 = buf[at + 1]!;
    let len = b1 & 0x7f, off = at + 2;
    if (len === 126) { if (buf.length - at < 4) break; len = buf.readUInt16BE(at + 2); off = at + 4; }
    else if (len === 127) { if (buf.length - at < 10) break; len = Number(buf.readBigUInt64BE(at + 2)); off = at + 10; }
    const masked = b1 & 0x80;
    const start = off + (masked ? 4 : 0);
    if (buf.length < start + len) break;
    let payload = buf.subarray(start, start + len);
    if (masked) payload = Buffer.from(payload.map((x, i) => x ^ buf[off + (i & 3)]!));
    at = start + len;
    const op = b0 & 0x0f, fin = b0 & 0x80;
    if (op === 0 && partial) partial.parts.push(payload);
    else if (op === 1 || op === 2) partial = { op, parts: [payload] };
    else { out.push([op, payload]); continue; } // control frames come whole, between fragments
    if (fin && partial) out.push([partial.op, Buffer.concat(partial.parts)]), (partial = null);
  }
  return { frames: out, rest: buf.subarray(at), partial };
}

// --- JSON-RPC ---

export class RequestRejected extends Error {}

export type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } };
/** A notification, or a request from the server (an approval: it has an id and wants an answer). */
export type Listener = (m: Message) => void;

export interface Conn {
  request<T = any>(method: string, params?: unknown, ms?: number): Promise<T>;
  /** The answer to a server request (an approval). */
  respond(id: number | string, result: unknown): void;
  on(l: Listener): () => void;
  closed: Promise<void>;
  close(): void;
  /** What initialize answered: the daemon's user agent (its version) and home. */
  server: { userAgent: string; codexHome: string };
}

export interface Transport {
  write(b: Buffer): void;
  onData(cb: (b: Buffer) => void): void;
  onClose(cb: () => void): void;
  end(): void;
}

const socketTransport = (s: Socket): Transport => ({
  write: (b) => void s.write(b),
  onData: (cb) => void s.on("data", cb),
  onClose: (cb) => (s.on("close", cb), void s.on("error", () => s.destroy())),
  end: () => void s.destroy(),
});

const CLIENT = { name: "rex_effort", title: "rex-effort", version: "1" };

/** The JSON-RPC session over a transport that is past its WebSocket handshake. Exported for the tests (no socket). */
export async function session(t: Transport, ms = 5000): Promise<Conn> {
  let next = 1;
  const pending = new Map<number | string, { ok: (v: any) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = new Set<Listener>();
  let buf = Buffer.alloc(0);
  let partial: { op: number; parts: Buffer[] } | null = null;
  let done = false;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  const shut = () => {
    if (done) return;
    done = true;
    for (const p of pending.values()) clearTimeout(p.timer), p.fail(new Error("codex app-server: disconnected"));
    pending.clear();
    resolveClosed();
  };
  const send = (m: object) => !done && t.write(frame(Buffer.from(JSON.stringify(m))));
  const handle = (text: string) => {
    let m: Message;
    try {
      m = JSON.parse(text);
    } catch {
      return; // not JSON: not ours to understand
    }
    if (!m || typeof m !== "object") return;
    if (m.id !== undefined && !m.method) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.fail(new RequestRejected(`codex app-server: ${m.error.message ?? "error"}`));
      else p.ok(m.result);
      return;
    }
    for (const l of listeners) {
      try {
        l(m);
      } catch (e) {
        console.error(`codex app-server listener: ${e}`);
      }
    }
  };
  t.onData((chunk) => {
    const r = unframe(Buffer.concat([buf, chunk]), partial);
    buf = Buffer.from(r.rest);
    partial = r.partial;
    for (const [op, payload] of r.frames) {
      if (op === 1 || op === 2) handle(payload.toString("utf8"));
      else if (op === 9) t.write(frame(payload, 10)); // ping → pong
      else if (op === 8) t.end();
    }
  });
  t.onClose(shut);
  const request = <T>(method: string, params?: unknown, wait = ms): Promise<T> =>
    done
      ? Promise.reject(new Error("codex app-server: disconnected"))
      : new Promise<T>((ok, fail) => {
          const id = next++;
          const timer = setTimeout(() => pending.delete(id) && fail(new Error(`codex app-server: ${method} timed out`)), wait);
          pending.set(id, { ok, fail, timer });
          send({ jsonrpc: "2.0", id, method, params: params ?? {} });
        });
  const init = await request<any>("initialize", { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } }).catch(
    (e) => (t.end(), Promise.reject(e)),
  );
  send({ jsonrpc: "2.0", method: "initialized" });
  return {
    request,
    respond: (id, result) => send({ jsonrpc: "2.0", id, result }),
    on: (l) => (listeners.add(l), () => listeners.delete(l)),
    closed,
    close: () => t.end(),
    server: { userAgent: String(init?.userAgent ?? ""), codexHome: String(init?.codexHome ?? "") },
  };
}

/** Connects to the daemon's socket: null when it is not this user's own, not there, or does not answer in time. */
export async function connect(path: string, ms = 3000): Promise<Conn | null> {
  const real = await ownSocket(path);
  if (!real) return null;
  return new Promise((resolve) => {
    const s = netConnect(real);
    const fail = () => (s.destroy(), resolve(null));
    const timer = setTimeout(fail, ms);
    s.once("error", fail);
    s.once("connect", () => {
      const key = randomBytes(16).toString("base64");
      s.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      let head = Buffer.alloc(0);
      const onHead = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        s.off("data", onHead);
        if (!/^HTTP\/1\.1 101/.test(head.toString("latin1", 0, end))) return fail();
        const t = socketTransport(s);
        const rest = head.subarray(end + 4);
        session(t, ms)
          .then((c) => (clearTimeout(timer), resolve(c)), fail);
        if (rest.length) s.emit("data", rest);
      };
      s.on("data", onHead);
    });
  });
}
