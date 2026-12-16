import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { on, once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const fixture = (name, index = 0) => JSON.parse(readFileSync(new URL(
  "../../../../engine/protocol/" + name + "-v1.fixtures.json", import.meta.url,
), "utf8")).accepted[index].reply.result;
const boardFixture = fixture("board", 1);
const results = {
  portfolio: [{ ...fixture("reads-portfolio")[0], name: "Fixture", session: "Fixture" }],
  board: {
    ...boardFixture,
    blocks: boardFixture.blocks.map(block => ({ ...block, ticket: null })),
    inbox: [], prs: [], tickets: [], checkouts: [], queue: [], actions: [],
  },
  block: fixture("reads-block"),
  "transcript.resolve": fixture("transcript-resolve"),
  "transcript.slice": {
    ...fixture("transcript-slice"),
    start: 0,
    total: 1,
    messages: [{ id: "fixture-message", role: "user", text: "Synthetic worker conversation." }],
  },
};

if (process.argv[2] === "peer") {
  const generation = Number(process.argv[3]);
  const reply = frame => process.stdout.write(JSON.stringify(frame) + "\n");
  process.on("message", frame => {
    if (frame === "close") process.exit(0);
    reply(frame);
  });
  // The started relay is synthetic. All command and event bytes cross normal stdio.
  reply({ version: 1, engine: "typescript", link: "up" });
  createInterface({ input: process.stdin }).on("line", line => {
    const frame = JSON.parse(line);
    process.send(frame);
    const { id, op } = frame;
    if (op === "ping") {
      reply({ id, result: { runtime: "typescript", implementation: "fixture-peer", protocol: {
        version: 1, operations: Object.keys(results), traceContext: "w3c", audiences: ["app"],
      } } });
    } else {
      assert.ok(Object.hasOwn(results, op), "only fixture reads are accepted");
      assert.equal(frame.audience, "app");
      if (generation === 1 && op === "transcript.slice" && frame.params.query?.limit === 99) return;
      const result = op === "transcript.slice"
        ? { ...results[op], log: "fixture-generation-" + generation + "/log" }
        : results[op];
      reply({ version: 1, id, result });
    }
  }).on("close", () => process.disconnect());
} else {
  const { sdkRelay } = await import("../../../../apps/desktop/src/main/sdkRelay.ts");
  const rows = [];
  const record = (kind, value) => rows.push({ kind, generation, value });
  const target = { effort: "Fixture", block: "block:worker" };
  const changed = { version: 1, event: { event: "transcript.changed", ...target } };
  let generation = 0;
  let child;
  const signal = AbortSignal.timeout(5000);
  const client = sdkRelay.connect({
    start() {
      const index = ++generation;
      child = spawn(process.execPath, [fileURLToPath(import.meta.url), "peer", String(index)], {
        stdio: ["pipe", "pipe", "inherit", "ipc"],
        env: {},
      });
      createInterface({ input: child.stdout }).on("line", line => record("from-relay", JSON.parse(line)));
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (line, ...args) => {
        record("to-relay", JSON.parse(line));
        return write(line, ...args);
      };
      return child;
    },
    onEvent() {},
  });
  const transitions = new Map();
  client.subscribe({ onConnectionState(state) {
    record("client-state", state);
    transitions.get(state)?.();
  } });
  const nextState = state => new Promise((resolve, reject) => {
    transitions.set(state, resolve);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const expectError = async (operation, code, afterDispatch = false) => {
    const error = await operation.catch(error => error);
    assert.equal(error.code, code);
    assert.equal(error.afterDispatch, afterDispatch);
    record("client-error", { code, afterDispatch });
    return error;
  };
  try {
    let ready = nextState("ready");
    client.start();
    await ready;
    assert.equal((await client.requestEngine("portfolio", {}))[0].name, target.effort);
    const board = await client.requestEngine("board", { effort: target.effort });
    assert.equal(board.blocks[0].id, target.block);
    assert.equal(board.blocks[0].state, "blocked");
    assert.equal((await client.requestEngine("block", { block: target.block, method: "process" })).foreground.pid, 42);
    const owner = await client.ownerLink();
    assert.equal((await owner.requestEngine("transcript.resolve", { block: target.block })).effort, target.effort);
    const notification = new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      owner.subscribeTranscript({
        changed(event) { record("client-transcript-change", event); resolve(event); },
        disconnected() { record("client-transcript-disconnected", target); },
      });
    });
    const first = await owner.requestEngine("transcript.slice", { ...target, query: { limit: 20 } });
    assert.equal(first.messages[0].text, "Synthetic worker conversation.");
    child.send(changed);
    assert.equal((await notification).block, target.block);
    await expectError(client.requestEngine("transcript.session", target), "unsupported_operation");

    const rexDown = nextState("rex-down");
    child.send({ version: 1, engine: "typescript", link: "down" });
    await rexDown;
    await expectError(client.requestEngine("portfolio", {}), "unavailable_before_dispatch");
    assert.equal((await owner.requestEngine("transcript.resolve", { block: target.block })).effort, target.effort);

    const accepted = on(child, "message", { signal });
    const inFlight = expectError(client.requestEngine("transcript.slice", { ...target, query: { limit: 99 } }),
      "disconnected_after_dispatch", true);
    for await (const [frame] of accepted) {
      if (frame.op === "transcript.slice" && frame.params.query?.limit === 99) break;
    }
    ready = nextState("ready");
    const down = nextState("disconnected");
    child.send("close");
    const lost = await inFlight;
    await down;
    await expectError(client.requestEngine("portfolio", {}), "unavailable_before_dispatch");
    await ready;
    const recovered = await lost.recover();
    assert.equal(recovered.status, "recovered");
    assert.equal(recovered.result.log, "fixture-generation-2/log");
    record("client-recovery", { status: recovered.status, log: recovered.result.log });
    assert.equal((await client.requestEngine("portfolio", {}))[0].name, target.effort);
    assert.equal((await client.ownerLink()).generation === owner.generation, false);
    assert.throws(owner.assertCurrent, { code: "unavailable_before_dispatch" });
    assert.equal(rows.filter(row => row.kind === "to-relay" && row.value.op === "transcript.session").length, 0);
    process.stdout.write(rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  } finally {
    const closed = child && child.exitCode === null ? once(child, "close", { signal }) : undefined;
    client.stop();
    await closed;
  }
}
