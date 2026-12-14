import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

export async function assertSnapshotsThroughOwner(t: TestContext, entry: string) {
  // A short path leaves room for the Unix socket name on macOS.
  const dir = mkdtempSync("/tmp/effort-cli-snapshots-");
  const bootstrap = join(dir, "bootstrap");
  const local = join(dir, "local-setup");
  writeFileSync(join(dir, "rex-effort-engine"),
    '#!/bin/sh\nif [ "$1" = serve ]; then printf "%s\\n" "$*" > "$EFFORT_SNAPSHOT_BOOTSTRAP";\n' +
    'else printf "%s\\n" "$*" >> "$EFFORT_TEST_LOCAL_SETUP"; fi\n', { mode: 0o755 });

  const effort = "Fixture";
  const requests: [op: string, params: unknown][] = [];
  const sockets = new Set<Socket>();
  const portfolio = [{ name: effort, live: true, effort: true }, { name: "Closed", live: false, inbox: null }];
  const home = {
    name: effort, host: "local", session: "session:fixture", blocks: [], queue: [],
    inbox: [
      { kind: "merge", id: "pr:fixture", block: "block:writer", title: "Merge", text: "Review ready" },
      { kind: "done", block: "block:agent", title: "Done", text: "Ready", verdict: { verdict: "reject", text: "" } },
    ],
  };
  const board = { ...home, revision: { host: "local", epoch: "fixture-epoch", sequence: 3 } };
  const handoff = { text: "# Handoff\n\nKeep exact whitespace.\n\n", at: "2026-01-01T00:00:00Z", final: false };
  const revision = { ...board.revision, observedAt: "2026-01-01T00:00:00Z" };
  const details = { session: effort, revision, blocks: [], agents: [], asks: [], done: [], merge: [], progress: [],
    tickets: [], checkouts: [], checkoutTree: [] };
  const answers: Record<string, unknown> = {
    "caller.resolve": { effort, block: "block:caller" },
    portfolio, board, handoff, "board.details": details,
    "portfolio.programs": [{ session: effort, counts: { blocked: 1, working: 2 } }],
    "archived.inventory": { session: null, observedAt: revision.observedAt, rows: [] },
  };
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const write = (message: object) => socket.write(JSON.stringify(message) + "\n");
    write({ engine: "typescript", link: "up", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params, version } = JSON.parse(line);
      if (op === "ping") {
        write({ id, result: { runtime: "typescript", protocol: { version: 1, operations: Object.keys(answers) } } });
        return;
      }
      assert.equal(version, 1, op);
      requests.push([op, params]);
      assert.ok(Object.hasOwn(answers, op), op);
      write({ id, version: 1, result: answers[op] });
    });
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(join(dir, "serve.sock"));
  await once(server, "listening");

  const cli = resolve(entry);
  const env = {
    HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "block:caller",
    PATH: dir, EFFORT_SNAPSHOT_BOOTSTRAP: bootstrap,
  };
  const run = (args: string[], state = dir) => promisify(execFile)(
    process.execPath, [cli, ...args], { cwd: dir, env: { ...env, REX_EFFORT_STATE: state }, timeout: 12_000 },
  );
  const cases = [
    { args: ["portfolio", "--json"], output: JSON.stringify(portfolio) + "\n" },
    { args: ["portfolio"], output: "Fixture: blocked 1 working 2\n" },
    { args: ["-e", "Alias", "inbox"], output: JSON.stringify([
      { id: "pr:fixture", title: "Merge", subtitle: "Review ready" },
      { id: "block:agent", title: "Done", subtitle: "Ready (reject before: -)" },
    ]) + "\n" },
    { args: ["-e", "Alias", "board", "--json"], output: JSON.stringify(home) + "\n" },
    { args: ["-e", "Alias", "handoff"], output: handoff.text },
    { args: ["-e", "Alias", "board", "--dry-run"], output: "\x1b[1;97;45m Fixture \x1b[0m \x1b[2m" +
      new Date(revision.observedAt).toTimeString().slice(0, 8) + "\x1b[0m\n\n\x1b[1;93m▌ INBOX (0)\x1b[0m" +
      "\n\n\x1b[1;94m▌ PROGRESS\x1b[0m\n\n\x1b[1;96m▌ BLOCKS\x1b[0m\n" },
    { args: ["-e", "Alias", "blocks"], output: "" },
    { args: ["-e", "Alias", "tickets", "EFT-193", "--json"], output: "[]\n" },
    { args: ["-e", "Alias", "archived"], output: "nothing archived\n" },
  ];

  for (const { args, output } of cases) {
    const { stdout, stderr } = await run(args);
    assert.equal(stdout, output, args.join(" "));
    assert.equal(stderr, "", args.join(" "));
  }
  const caller = { effort: "Alias", block: "block:caller" };
  assert.deepEqual(requests, [
    ["portfolio", {}], ["portfolio.programs", {}],
    ["caller.resolve", caller], ["board", { effort }],
    ["caller.resolve", caller], ["board", { effort }],
    ["caller.resolve", caller], ["handoff", { effort }],
    ["caller.resolve", caller], ["board.details", { effort }],
    ["caller.resolve", caller], ["board.details", { effort }],
    ["caller.resolve", caller], ["board.details", { effort }],
    ["caller.resolve", caller], ["archived.inventory", { effort }],
  ]);

  // The installed CLI must bind a manual start to what this owner just showed.
  requests.length = 0;
  const queued = { name: "Next", identity: "queued-1", after: "block:previous" };
  answers.board = { ...board, queue: [queued] };
  answers["queue.start"] = "started Next";
  const args = ["-e", "Alias", "queue", "start", "next"];
  const started = await run(args);
  assert.equal(started.stdout, "started Next\n");
  assert.equal(started.stderr, "");
  assert.deepEqual(requests, [
    ["caller.resolve", caller], ["board", { effort }],
    ["queue.start", { effort, name: "next", callerBlock: caller.block, by: caller.block,
      expectedQueueId: queued.identity, expectedAfter: queued.after }],
  ]);
  requests.length = 0;
  await assert.rejects(promisify(execFile)(process.execPath, [cli, ...args], {
    cwd: dir, env: { ...env, REX_EFFORT_QUEUE_CLAIM: "automatic" }, timeout: 12_000,
  }), { code: 1, stdout: "", stderr: /compatibility installation/ });
  assert.equal(requests.length, 0, "a detached claim cannot become a manual start");

  const observed = { block: "block:agent", name: "Agent" };
  answers["terminal.resolve"] = observed;
  answers["terminal.capture"] = { block: observed.block, text: "  before\nafter  " };
  answers["terminal.key"] = { status: "done", value: { ...observed, keys: ["down", "enter"] } };
  const read = await run(["-e", "Alias", "capture", "Agent", "-n", "2"]);
  assert.deepEqual([read.stdout, read.stderr], ["  before\nafter  \n", ""]);
  const press = await run(["-e", "Alias", "key", "Agent", "down", "enter"]);
  assert.deepEqual([press.stdout, press.stderr], ["pressed down enter in Agent\n", ""]);
  const requestId = (requests.at(-1)?.[1] as { requestId: string }).requestId;
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(requests, [
    ["caller.resolve", caller], ["terminal.resolve", { effort, target: "Agent" }],
    ["terminal.capture", { effort, block: observed.block, lines: 2 }],
    ["caller.resolve", caller], ["terminal.resolve", { effort, target: "Agent" }],
    ["terminal.key", { effort, block: observed.block, keys: ["down", "enter"], requestId }],
  ]);

  const missing = join(dir, "missing");
  mkdirSync(missing);
  const outsideRex = { HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: dir,
    EFFORT_SNAPSHOT_BOOTSTRAP: bootstrap, EFFORT_TEST_LOCAL_SETUP: local };
  const checks = [
    ["--inspect", "project.inspect", { root: "/example", known: null }],
    ["--provider", "project.provider", { agent: "codex", existing: false }],
    ["--git-state", "project.git", { initialized: false }],
  ] as const;
  requests.length = 0;
  for (const [flag, op, response] of checks) {
    answers[op] = response;
    const argv = [cli, "-e", effort, "project-lead", flag];
    const result = await promisify(execFile)(process.execPath, argv, { cwd: dir, env: outsideRex, timeout: 12_000 });
    assert.equal(result.stdout, JSON.stringify(response) + "\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(requests.splice(0), [[op, { host: "local", effort }]]);
    assert.deepEqual(await promisify(execFile)(process.execPath, argv, {
      cwd: dir, env: { ...outsideRex, REX_EFFORT_STATE: missing }, timeout: 12_000,
    }), { stdout: "", stderr: "" });
  }
  assert.deepEqual(await promisify(execFile)(process.execPath, [cli, "-e", effort, "project-lead", "--initialize-git", "--project-key", "test"], {
    cwd: dir, env: outsideRex, timeout: 12_000,
  }), { stdout: "", stderr: "" });
  assert.equal(requests.length, 0);
  for (const { args } of cases) {
    await assert.rejects(run(args, missing), {
      code: 1, stdout: "", stderr: /start (?:or update )?(?:the )?Effort engine/i,
    }, args.join(" "));
  }
  assert.equal(existsSync(bootstrap), false, "snapshot commands never launch an engine");
}
