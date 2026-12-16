import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

test("Run creates one unfocused Rex window in the exact source session and checkout", async t => {
  const fixture = mkdtempSync(join(tmpdir(), "effort-window-run-"));
  const home = join(fixture, "config");
  const state = join(fixture, "state");
  const cwd = join(fixture, "source checkout");
  const longSession = "session:" + "s".repeat(128);
  const log = join(fixture, "rex.jsonl");
  const observed = join(fixture, "window-observed");
  const env = { REX_EFFORT_HOME: home, REX_EFFORT_STATE: state, PATH: fixture + ":" + process.env.PATH };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(fixture, { recursive: true, force: true });
  });
  for (const dir of [join(home, "efforts"), state, cwd]) mkdirSync(dir, { recursive: true });
  for (const [effort, session] of [["Example", "Example Session"], ["Other", "Other Session"]]) {
    writeFileSync(join(home, "efforts", effort + ".json"), JSON.stringify({ session }));
  }
  writeFileSync(log, "");
  writeFileSync(join(fixture, "rex"), "#!" + process.execPath + "\n" + `
const { appendFileSync, createReadStream, existsSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const reply = data => console.log(JSON.stringify(data));
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "do" && args[1] === "--all") {
  const fifo = JSON.parse(args.at(-1)).fifo;
  const row = (id, label) => ({
    block: { block_id: id, label, creator_name: "com.superlogical.terminal", placement: "placed" },
    process: { foreground: { cwd: ${JSON.stringify(cwd)} } },
  });
  createInterface({ input: createReadStream(fifo) }).on("line", line => {
    const { id, op, args, method } = JSON.parse(line);
    if (op === "call" && method === "session.list")
      return reply({ id, result: { sessions: [{ session_id: "session:example", label: "Example Session" }] } });
    if (op !== "snap") return reply({ id, error: "Not handled by the fixture" });
    const blocks = [row("block:source", "Source")];
    if (existsSync(${JSON.stringify(observed)})) blocks.push(row("block:run", "run proof"));
    reply({ id, result: { sid: "session:example", view: { windows: [] }, blocks: blocks.filter(row => !args.only || row.block.block_id === args.only) } });
  });
} else if (args[0] === "do") {
  const query = JSON.parse(args.at(-1));
  if (query.name) {
    const sessions = {
      "Example Session": "session:example", "Other Session": "session:other", "Release @ QA": "session:plain",
      "Long Session": ${JSON.stringify(longSession)}, "Oversized Session": ${JSON.stringify(longSession + "s")},
    };
    // snap.lua answers a session id that Rex lists as itself (EFT-299).
    reply({ sid: Object.values(sessions).includes(query.name) ? query.name : sessions[query.name] });
  } else {
    assert.equal(query.sid, args[2]);
    assert.equal(query.metadata_only, true);
    const hit = query.sid === "session:example" && ["block:source", "block:process-missing", "block:cwd-missing"].includes(query.only)
      || query.sid === "session:plain" && query.only === "block:plain"
      || query.sid === ${JSON.stringify(longSession)} && query.only === "block:long";
    reply({ blocks: hit ? [{
      block: { block_id: query.only, label: "Source", creator_name: "com.superlogical.terminal" },
      ...(query.only !== "block:process-missing" && {
        process: { foreground: { cwd: query.only === "block:source" ? ${JSON.stringify(cwd)} : "" } },
      }),
    }] : [] });
  }
} else if (args[0] === "window" && args[1] === "new") {
  if (args[4] === "run proof") writeFileSync(${JSON.stringify(observed)}, "");
  if (args.at(-1).startsWith("interrupted")) console.log("response interrupted after creation");
  else reply({ window_id: "window:run", block_ids: ["block:run", "block:other"] });
} else throw Error("Unexpected Rex command " + JSON.stringify(args));
`, { mode: 0o700 });

  const { runWorkflowOperation } = await import("./runWindow.ts");
  const { operationJournal } = await import("./operationJournal.ts");
  const run = (params: Parameters<typeof runWorkflowOperation>[1], signal?: AbortSignal) =>
    runWorkflowOperation("window.run", params, signal);
  const windows = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[])
    .filter(args => args[0] === "window");
  const restart = (params: Parameters<typeof run>[0]) => {
    const program = `import { runWorkflowOperation } from ${JSON.stringify(new URL("./runWindow.ts", import.meta.url).href)};
console.log(JSON.stringify(await runWorkflowOperation("window.run", JSON.parse(process.argv[1]))));`;
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", program, JSON.stringify(params)],
      { env: process.env, encoding: "utf8" }));
  };
  const input = { effort: "Example", block: "block:source", command: "/bin/tool    arg\nprintf second", requestId: "run-1" };

  const result = await run(input);
  assert.deepEqual(result, { status: "done", value: { session: "session:example", block: "block:run", window: "window:run" } });
  assert.deepEqual(restart(input), result);
  await assert.rejects(run({ ...input, command: "different" }), /identifies different input/);
  assert.deepEqual(windows(), [[
    "window", "new", "-s", "session:example", "run bin tool arg", "-c", cwd,
    "--focus=false", "--json", "--", "zsh", "-ilc", input.command + "\nexec zsh -il",
  ]]);

  await assert.rejects(run({ ...input, effort: "Other", requestId: "wrong-session" }), /absent from this effort/);
  await assert.rejects(run({ ...input, block: "block:missing", requestId: "wrong-block" }), /absent from this effort/);
  await assert.rejects(run({ ...input, effort: join(home, "efforts", "Example.json"), requestId: "bad-path" }), /Choose an effort/);
  await assert.rejects(run({ ...input, block: "block:source@remote", requestId: "wrong-host" }), /Choose an effort/);
  await assert.rejects(run({ ...input, requestId: "outside", cwd: "/untrusted" } as typeof input), /Choose an effort/);
  await assert.rejects(run({ ...input, requestId: "cancelled" }, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(run({ ...input, effort: "Oversized Session", requestId: "oversized" }), /valid source session/);
  await assert.rejects(run({ ...input, block: "block:process-missing", requestId: "no-process" }), /confirm the source block's working directory/);
  await assert.rejects(run({ ...input, block: "block:cwd-missing", requestId: "no-cwd", requireCwd: true }), /confirm the source block's working directory/);
  assert.equal(windows().length, 1);

  const receipt = operationJournal("window.run", "window-run-receipts");
  const locked = await receipt.lock("already-running");
  assert.ok(locked);
  try {
    assert.equal((await run({ ...input, requestId: "already-running" })).status, "in_progress");
  } finally {
    locked();
  }
  assert.equal(windows().length, 1);

  const interrupted = { ...input, requestId: "uncertain", command: "interrupted" };
  assert.equal((await run(interrupted)).status, "uncertain");
  assert.equal(restart(interrupted).status, "uncertain");
  assert.equal(windows().length, 2);

  const plain = { effort: "Release @ QA", block: "block:plain", requestId: "plain", command: "pwd" };
  assert.equal((await run(plain)).status, "done");
  assert.deepEqual(windows().at(-1), [
    "window", "new", "-s", "session:plain", "run pwd", "--focus=false", "--json", "--", "zsh", "-ilc", "pwd\nexec zsh -il",
  ]);
  const long = { effort: "Long Session", block: "block:long", requestId: "long", command: "pwd" };
  assert.deepEqual(await run(long), { status: "done", value: { session: longSession, block: "block:run", window: "window:run" } });

  await t.test("the v1 owner refreshes the Board and broadcasts the created block", { timeout: 20_000 }, async t => {
    const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
    const child = spawn(process.execPath, [entry, "serve"], { stdio: ["pipe", "pipe", "pipe"] });
    const closed = once(child, "close");
    const stream = createInterface({ input: child.stdout });
    const lines = stream[Symbol.asyncIterator]();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    t.after(async () => {
      child.kill();
      await closed;
      stream.close();
    });
    const events: unknown[] = [];
    const next = async (matches: (message: any) => boolean) => {
      for (;;) {
        const row = await lines.next();
        assert.equal(row.done, false, stderr);
        const message = JSON.parse(row.value);
        if (message.event) events.push(message.event);
        if (matches(message)) return message;
      }
    };
    await next(message => message.link === "up");
    const request = async (id: number, op: string, params: object) => {
      child.stdin.write(JSON.stringify({ version: 1, id, op, params }) + "\n");
      const reply = await next(message => message.id === id);
      assert.ok(reply.result, String(reply.error ?? stderr));
      return reply.result;
    };
    const board = { effort: "Example" };
    const before = await request(1, "board", board);
    assert.deepEqual(before.blocks.map((block: { id: string }) => block.id), ["block:source"]);
    assert.deepEqual(await request(2, "window.run", { ...input, command: "proof", requestId: "wire-proof" }),
      { status: "done", value: { session: "session:example", block: "block:run", window: "window:run" } });
    assert.ok(events.some(event => JSON.stringify(event) === JSON.stringify({ event: "window_created", session: "session:example", block: "block:run" })));
    const deadline = Date.now() + 5_000;
    let nextId = 3;
    let blockVisible = false;
    while (!blockVisible && Date.now() < deadline) {
      const after = await request(nextId++, "board", board);
      blockVisible = after.blocks.some((block: { id: string }) => block.id === "block:run");
      if (!blockVisible) await delay(25);
    }
    assert.ok(blockVisible, "The owner did not publish the new block on the Board. " + stderr);
  });
});
