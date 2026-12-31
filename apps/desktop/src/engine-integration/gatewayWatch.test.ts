import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const gateway = fileURLToPath(new URL("../../../../packages/gateway/bin/rex-effort-gateway.mjs", import.meta.url));

test("the headless gateway tells a reader when an open conversation grows, also after its engine restarts", { timeout: 20_000 }, async t => {
  // A socket path has room for about 100 characters.
  const root = await mkdtemp("/tmp/effort-gateway-watch-");
  const env = { ...process.env, HOME: root, REX_EFFORT_HOME: join(root, "config"), REX_EFFORT_STATE: join(root, "state") };
  t.mock.property(process, "env", env);
  const { createTranscriptConnection } = await import("../../../../engine/node/src/engine/desktopTranscript.ts");
  const effort = "Atlas", block = "block:worker";
  const transcript = join(root, "chat.jsonl"), socket = join(root, "serve.sock");
  const user = (text: string) => JSON.stringify({ type: "user", uuid: text, message: { role: "user", content: text } }) + "\n";
  await mkdir(join(root, "config", "efforts"), { recursive: true });
  await mkdir(join(root, "state", effort), { recursive: true });
  await writeFile(join(root, "config", "efforts", effort + ".json"), JSON.stringify({ session: effort }));
  await writeFile(transcript, user("first"));
  await writeFile(join(root, "state", effort, "state.json"),
    JSON.stringify({ transcripts: { [block]: { kind: "claude", transcript_path: transcript, session_id: "demo" } } }));

  // The engine's own transcript reader and watches behind its socket, with no Rex.
  const peers = new Set<Socket>();
  const operations = ["caller.resolve", "terminal.history", "transcript.slice"];
  const engine = createServer(peer => {
    peers.add(peer);
    const say = (frame: object) => { if (!peer.destroyed) peer.write(JSON.stringify(frame) + "\n"); };
    const reader = createTranscriptConnection(target => say({ version: 1, event: { event: "transcript.changed", ...target } }));
    peer.on("error", () => {});
    peer.on("close", () => { peers.delete(peer); reader.close(); });
    say({ version: 1, engine: "typescript", link: "up" });
    createInterface({ input: peer }).on("line", async line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") return say({ id, result: { runtime: "typescript", protocol: { version: 1, operations } } });
      const result = op === "caller.resolve" ? { effort, block } : await reader.read("transcript.slice", params);
      say({ version: 1, id, result });
    });
  });
  engine.listen(socket);
  await once(engine, "listening");

  const child = spawn(process.execPath, [gateway, "--socket", socket, "--port", "0"], { env, stdio: ["ignore", "ignore", "pipe"] });
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    engine.close();
    await rm(root, { recursive: true, force: true });
  });
  let base = "";
  for await (const line of createInterface({ input: child.stderr })) {
    base = /http:\/\/127\.0\.0\.1:\d+/.exec(line)?.[0] ?? "";
    if (base) break;
  }

  const events: Record<string, unknown>[] = [];
  const waiting = new Set<() => void>();
  const stream = await fetch(base + "/bridge/events", { signal: stop.signal });
  void (async () => {
    let text = "";
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (text + chunk).split("\n\n");
      text = parts.pop()!;
      for (const part of parts) if (part.startsWith("data: ")) events.push(JSON.parse(part.slice(6)));
      waiting.forEach(check => check());
    }
  })().catch(() => {});
  const changed = () => new Promise<void>(resolve => {
    const check = () => { if (events.some(e => e.block === block)) (waiting.delete(check), resolve()); };
    waiting.add(check);
    check();
  });
  const read = async () => {
    const answer = await fetch(base + "/bridge/transcriptSlice", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([block, { limit: 20 }]),
    });
    const body = await answer.json() as { messages: { text: string }[] };
    assert.equal(answer.status, 200, JSON.stringify(body));
    return body.messages.map(message => message.text);
  };

  // Until the gateway has reached the engine, a read is refused.
  let first = await read().catch(() => null);
  for (let tries = 0; !first && tries < 100; tries++) {
    await delay(50);
    first = await read().catch(() => null);
  }
  assert.deepEqual(first, ["first"]);
  events.length = 0;
  await appendFile(transcript, user("second"));
  await changed();
  assert.deepEqual(await read(), ["first", "second"]);

  // A new connection watches nothing yet: the reader is told to read again, which watches again.
  events.length = 0;
  for (const peer of peers) peer.destroy();
  await changed();
  await read();
  events.length = 0;
  await appendFile(transcript, user("third"));
  await changed();
  assert.deepEqual(await read(), ["first", "second", "third"]);
});
