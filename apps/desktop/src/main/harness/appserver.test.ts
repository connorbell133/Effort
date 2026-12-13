import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, frame, ownSocket, session, type Transport, unframe } from "../../../../../engine/node/src/adapters/harness/appserver.ts";
import { createCodexLive } from "../../../../../engine/node/src/adapters/harness/codexLive.ts";

/** Synthetic JSON-RPC responses for the in-memory daemon. */
const REC = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/codex-appserver.json"), "utf8"));
const THREAD = REC["thread/read loaded"].thread.id as string;

/** A server frame: unmasked, as the daemon sends them. */
function serverFrame(text: string, opcode = 1, fin = true): Buffer {
  const p = Buffer.from(text);
  const n = p.length;
  const head = n < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, n]) : Buffer.from([(fin ? 0x80 : 0) | opcode, 126, n >> 8, n & 255]);
  return Buffer.concat([head, p]);
}

/**
 * A daemon in memory: answers each request from `answer` (undefined: never answers; an Error: a JSON-RPC error),
 * sending a notification it does not know first, as the real one interleaves them.
 */
function fakeDaemon(answer: (method: string, params: any) => unknown) {
  const sent: any[] = [];
  let onData: (b: Buffer) => void = () => {};
  let onClose: () => void = () => {};
  const t: Transport = {
    write: (b) => {
      for (const [, payload] of unframe(b).frames) {
        const m = JSON.parse(payload.toString());
        sent.push(m);
        if (m.id === undefined) continue;
        const r = answer(m.method, m.params);
        if (r === undefined) continue;
        onData(serverFrame(JSON.stringify({ method: "something/new", params: { x: 1 } })));
        onData(serverFrame(JSON.stringify(r instanceof Error ? { id: m.id, error: { code: -32600, message: r.message } } : { id: m.id, result: r })));
      }
    },
    onData: (cb) => (onData = cb),
    onClose: (cb) => (onClose = cb),
    end: () => onClose(),
  };
  return { t, sent, push: (b: Buffer) => onData(b), drop: () => onClose() };
}

const daemon = (method: string, params: any): unknown => {
  if (method === "initialize") return REC.server;
  if (method === "thread/read") return params.threadId === THREAD ? REC["thread/read loaded"] : REC["thread/read notLoaded"];
  if (method === "model/list") return REC["model/list"];
  if (method === "turn/start") return REC["turn/start"];
  if (method === "thread/resume" && params.threadId === THREAD) return { thread: REC["thread/read loaded"].thread };
  return new Error(`unknown method ${method}`);
};

test("frames: masked out, read back whole across 7-, 16- and 64-bit lengths and split chunks", () => {
  for (const n of [5, 300, 70_000]) {
    const text = "x".repeat(n);
    const f = frame(Buffer.from(text));
    assert.equal(f[1]! & 0x80, 0x80); // a client frame is masked
    const { frames, rest } = unframe(f);
    assert.equal(frames[0]![1].toString(), text);
    assert.equal(rest.length, 0);
    const half = unframe(f.subarray(0, 3));
    assert.equal(half.frames.length, 0); // not whole yet: kept for the next chunk
    assert.equal(half.rest.length, 3);
  }
  // a message in two fragments, a ping between them
  const parts = Buffer.concat([serverFrame('{"a":', 1, false), serverFrame("hi", 9), serverFrame("1}", 0, true)]);
  const r = unframe(parts);
  assert.deepEqual(r.frames.map(([op, p]) => [op, p.toString()]), [[9, "hi"], [1, '{"a":1}']]);
});

test("session: initialize, then requests matched by id; unknown notifications and junk never throw", async () => {
  const d = fakeDaemon(daemon);
  const c = await session(d.t);
  assert.match(c.server.userAgent, /1\.0\.0/); // the daemon's version, from initialize
  assert.deepEqual(d.sent.slice(0, 2).map((m) => m.method), ["initialize", "initialized"]);
  assert.equal(d.sent[0].params.clientInfo.name, "rex_effort");
  const seen: string[] = [];
  c.on((m) => seen.push(String(m.method)));
  d.push(serverFrame("not json"));
  d.push(serverFrame("null"));
  d.push(serverFrame(JSON.stringify({ id: 999, result: 1 }))); // an answer to nothing we asked
  const r = await c.request("thread/read", { threadId: THREAD });
  assert.equal(r.thread.model, "gpt-test-large");
  assert.ok(seen.includes("something/new"));
  await assert.rejects(c.request("fs/remove", {}), /unknown method/);
});

test("session: a request with no answer times out; a drop fails what is in flight and every later request", async () => {
  const d = fakeDaemon((m, p) => (m === "turn/start" ? undefined : daemon(m, p)));
  const c = await session(d.t);
  await assert.rejects(c.request("turn/start", {}, 20), /timed out/);
  const inFlight = c.request("turn/start", {}, 5000);
  d.drop();
  await assert.rejects(inFlight, /disconnected/);
  await assert.rejects(c.request("thread/read", {}), /disconnected/);
  await c.closed;
});

test("session: a server request (an approval) reaches listeners with its id, and respond answers it", async () => {
  const d = fakeDaemon(daemon);
  const c = await session(d.t);
  const got: any[] = [];
  c.on((m) => got.push(m));
  d.push(serverFrame(JSON.stringify({ id: 7, method: "item/commandExecution/requestApproval", params: { threadId: THREAD } })));
  assert.equal(got.at(-1).id, 7);
  c.respond(7, { decision: "accept" });
  assert.deepEqual(d.sent.at(-1), { jsonrpc: "2.0", id: 7, result: { decision: "accept" } });
});

test("ownSocket: only this user's own socket, in a folder no one else can write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "as-"));
  chmodSync(dir, 0o700);
  const path = join(dir, "s.sock");
  const srv = createServer().listen(path);
  await new Promise((r) => srv.once("listening", r));
  try {
    assert.ok(await ownSocket(path));
    assert.equal(await ownSocket(path, (process.getuid?.() ?? 0) + 1), null); // someone else's
    chmodSync(dir, 0o777); // others could swap a socket in
    assert.equal(await ownSocket(path), null);
    chmodSync(dir, 0o700);
    writeFileSync(join(dir, "f"), "");
    assert.equal(await ownSocket(join(dir, "f")), null); // not a socket
    assert.equal(await ownSocket(join(dir, "none")), null);
    assert.equal(await connect(join(dir, "none")), null);
  } finally {
    srv.close();
  }
});

test("connect: the WebSocket handshake over the socket, then initialize; not a WebSocket answers null", async () => {
  const dir = mkdtempSync(join(tmpdir(), "as-"));
  chmodSync(dir, 0o700);
  const path = join(dir, "s.sock");
  const srv = createServer((s) => {
    let buf = Buffer.alloc(0);
    let upgraded = false;
    s.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        upgraded = true;
        buf = buf.subarray(end + 4);
        s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      }
      const r = unframe(buf);
      buf = Buffer.from(r.rest);
      for (const [, p] of r.frames) {
        const m = JSON.parse(p.toString());
        if (m.id !== undefined) s.write(serverFrame(JSON.stringify({ id: m.id, result: daemon(m.method, m.params) })));
      }
    });
  }).listen(path);
  await new Promise((r) => srv.once("listening", r));
  try {
    const c = (await connect(path))!;
    assert.ok(c);
    assert.equal((await c.request("model/list", {})).data.length, REC["model/list"].data.length);
    c.close();
    await c.closed;
  } finally {
    srv.close();
  }
  const http = join(dir, "h.sock");
  const srv2 = createServer((s) => s.end("HTTP/1.1 400 Bad Request\r\n\r\n")).listen(http);
  await new Promise((r) => srv2.once("listening", r));
  try {
    assert.equal(await connect(http, 500), null);
  } finally {
    srv2.close();
  }
});

// --- codexLive: the daemon as a block's second channel ---

const useDaemon = (answer: (m: string, p: any) => unknown) => {
  const d = fakeDaemon(answer);
  return { d, live: createCodexLive(() => session(d.t)) };
};

test("send: a turn over the daemon when it holds the block's thread; else false, so it is typed", async () => {
  const { d, live } = useDaemon(daemon);
  assert.equal(await live.send("/h", THREAD, "hello"), true);
  const turn = d.sent.find((m) => m.method === "turn/start");
  assert.deepEqual(turn.params, { threadId: THREAD, input: [{ type: "text", text: "hello", text_elements: [] }] });
  const other = REC["thread/read notLoaded"].thread.id;
  assert.equal(await live.send("/h", other, "x"), false); // not loaded in the daemon: its TUI is not the daemon's client
  assert.equal(d.sent.filter((m) => m.method === "turn/start").length, 1);
  assert.equal(await live.send("/h", "../../etc", "x"), false); // not a thread id: never sent
  assert.equal(await live.send("/h", "", "x"), false);
});

test("send: refused by the daemon → false (typed); no answer in time → throws, so it is never typed twice", async () => {
  const rejected = useDaemon((m, p) => (m === "turn/start" ? new Error("thread disconnected before turn was accepted") : daemon(m, p)));
  assert.equal(await rejected.live.send("/h", THREAD, "x"), false);
  const { d, live } = useDaemon((m, p) => (m === "turn/start" ? undefined : daemon(m, p)));
  const sent = live.send("/h", THREAD, "x");
  setTimeout(() => d.drop(), 20);
  await assert.rejects(sent, /may not have got/);
});

test("no daemon, or it went away: typed and read from files; the next use connects again", async () => {
  const offline = createCodexLive(async () => null);
  assert.equal(await offline.send("/h", THREAD, "x"), false);
  assert.equal(await offline.models("/h", THREAD), null);
  const daemons = [fakeDaemon(daemon), fakeDaemon(daemon)];
  let made = 0;
  const live = createCodexLive(() => session(daemons[made++]!.t));
  assert.ok(await live.models("/h", THREAD));
  assert.ok(await live.models("/h", THREAD));
  assert.equal(made, 1);
  daemons[0]!.drop();
  await new Promise((r) => setImmediate(r));
  assert.ok(await live.models("/h", THREAD));
  assert.equal(made, 2);
});

test("lead readiness reports a thread the replacement daemon has not loaded and recovers after it resumes", async () => {
  let resumed = false;
  const account = (method: string, params: any) =>
    method === "account/read" ? { requiresOpenaiAuth: true, account: { type: "chatgpt" } } : daemon(method, params);
  const original = fakeDaemon(account);
  const replacement = fakeDaemon((method, params) => method === "thread/read" && !resumed ?
    { thread: { ...REC["thread/read notLoaded"].thread, id: THREAD } } : account(method, params));
  const connections = [original, replacement];
  const live = createCodexLive(() => session(connections.shift()!.t));

  assert.equal(await live.readiness("/h", THREAD), "ready");
  original.drop();
  await new Promise((r) => setImmediate(r));
  assert.equal(await live.readiness("/h", THREAD), "notLoaded");
  assert.equal(replacement.sent.some(m => m.method === "account/read" || m.method === "thread/resume"), false);
  resumed = true;
  assert.equal(await live.readiness("/h", THREAD), "ready");

  assert.equal(await createCodexLive(async () => null).readiness("/h", THREAD), "unavailable");
  const rejected = useDaemon((method, params) => method === "thread/read" ? new Error("thread not found") : account(method, params));
  assert.equal(await rejected.live.readiness("/h", THREAD), "unavailable");
  const signedOut = useDaemon((method, params) => method === "account/read" ? { requiresOpenaiAuth: true, account: null } : daemon(method, params));
  assert.equal(await signedOut.live.readiness("/h", THREAD), "unavailable");
});

test("models: the daemon's list, the thread's model and effort now, and that model's efforts", async () => {
  const { live } = useDaemon(daemon);
  const m = (await live.models("/h", THREAD))!;
  assert.equal(m.models.length, REC["model/list"].data.filter((x: any) => !x.hidden).length);
  assert.deepEqual(m.models[1], { id: "gpt-test-large", label: "Example Large", description: REC["model/list"].data[1].description });
  assert.deepEqual(m.current, { model: "gpt-test-large", effort: "low", fast: null });
  assert.deepEqual(m.efforts, ["low", "medium", "high"]);
  assert.equal(await live.models("/h", REC["thread/read notLoaded"].thread.id), null);
});


test("live: a watched thread's approval questions and streamed text; another thread's are never read or answered", async () => {
  const { d, live } = useDaemon(daemon);
  const seen: string[] = [];
  live.onChange((t) => seen.push(t));
  const other = "00000000-0000-4000-8000-000000000005";
  assert.deepEqual(live.liveOf(THREAD), { approvals: [], text: null }); // not watched: nothing
  assert.equal(await live.watch("/h", THREAD), true);
  assert.deepEqual(d.sent.find((m) => m.method === "thread/resume").params, { threadId: THREAD, excludeTurns: true });
  assert.equal(await live.watch("/h", REC["thread/read notLoaded"].thread.id), false); // not loaded: never loaded by us
  assert.equal(d.sent.filter((m) => m.method === "thread/resume").length, 1);
  const ask = (id: number, threadId: string, method = "item/commandExecution/requestApproval", extra = {}) =>
    d.push(serverFrame(JSON.stringify({ id, method, params: { threadId, turnId: "u", itemId: "i", startedAtMs: 0, ...extra } })));
  ask(28, THREAD, undefined, { command: "/bin/zsh -lc 'touch approved.txt'", cwd: "/w", reason: "Allow creating approved.txt?" });
  ask(29, other); // the human's thread, say
  d.push(serverFrame(JSON.stringify({ method: "item/started", params: { threadId: THREAD, item: { type: "fileChange", id: "f1", changes: [{ path: "/w/a.ts", kind: { type: "add" }, diff: "" }] } } })));
  ask(30, THREAD, "item/fileChange/requestApproval", { itemId: "f1", reason: null });
  ask(31, THREAD, "item/tool/requestUserInput"); // not an approval: the terminal answers it
  const l = live.liveOf(THREAD);
  assert.deepEqual(l.approvals.map((a) => [a.id, a.kind, a.command, a.files]), [
    [28, "command", "/bin/zsh -lc 'touch approved.txt'", []],
    [30, "file", null, ["/w/a.ts"]],
  ]);
  assert.deepEqual(live.liveOf(other), { approvals: [], text: null });
  assert.equal(await live.approve("/h", other, 29, "accept"), false); // never answers a thread it did not watch
  assert.equal(await live.approve("/h", THREAD, 29, "accept"), false); // nor another thread's id through this one
  assert.equal(await live.approve("/h", THREAD, 28, "rm -rf"), false); // nor a decision it does not offer
  assert.equal(d.sent.filter((m) => m.id === 29 || (m.id === 28 && m.result)).length, 0);
  assert.equal(await live.approve("/h", THREAD, 28, "accept"), true);
  assert.deepEqual(d.sent.at(-1), { jsonrpc: "2.0", id: 28, result: { decision: "accept" } });
  d.push(serverFrame(JSON.stringify({ method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 28 } })));
  d.push(serverFrame(JSON.stringify({ method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 30 } }))); // answered in the terminal
  assert.deepEqual(live.liveOf(THREAD).approvals, []);
  // streamed text: deltas of one message add up; its completion clears it (the rollout has it then)
  const delta = (itemId: string, text: string) => d.push(serverFrame(JSON.stringify({ method: "item/agentMessage/delta", params: { threadId: THREAD, itemId, delta: text } })));
  delta("m1", "I");
  delta("m1", "’ll run");
  assert.equal(live.liveOf(THREAD).text, "I’ll run");
  delta("m2", "Next");
  assert.equal(live.liveOf(THREAD).text, "Next");
  d.push(serverFrame(JSON.stringify({ method: "item/completed", params: { threadId: THREAD, item: { id: "m2", type: "agentMessage" } } })));
  assert.equal(live.liveOf(THREAD).text, null);
  assert.ok(seen.length >= 6 && seen.every((t) => t === THREAD));
  d.drop(); // gone with the connection: the next one subscribes again
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(live.liveOf(THREAD), { approvals: [], text: null });
});


test("concurrent callers share the result when the daemon refuses a subscription", async () => {
  const { d, live } = useDaemon((m, p) => m === "thread/resume" ? new Error("not available") : daemon(m, p));
  const results = await Promise.all([live.watch("/h", THREAD), live.watch("/h", THREAD)]);
  assert.deepEqual(results, [false, false]);
  assert.equal(d.sent.filter(m => m.method === "thread/resume").length, 1);
});
