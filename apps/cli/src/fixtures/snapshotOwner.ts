import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { boardFixture, observedAt, queueFixture } from "./board.ts";

export async function assertSnapshotsThroughOwner(t: TestContext, entry: string, desktopEntry?: string) {
  // A short path leaves room for the Unix socket name on macOS.
  const dir = mkdtempSync("/tmp/effort-cli-snapshots-");
  const bootstrap = join(dir, "bootstrap");
  const local = join(dir, "local-setup");
  writeFileSync(join(dir, "rex-effort-engine"),
    '#!/bin/sh\nif [ "$1" = serve ]; then printf "%s\\n" "$*" > "$EFFORT_SNAPSHOT_BOOTSTRAP";\n' +
    'elif [ "$1" = queue ]; then printf "%s\\n" "No confirmed queue claim." >&2; exit 1;\n' +
    'else printf "%s\\n" "$*" >> "$EFFORT_TEST_LOCAL_SETUP"; fi\n', { mode: 0o755 });

  const effort = "Fixture";
  const requests: [op: string, params: unknown][] = [];
  const sockets = new Set<Socket>();
  const summary = { session: "Fixture", effort: true, host: "local", problems: [], needs_you: 0,
    live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, archived: null };
  const portfolio = [
    { ...summary, name: effort, live: true },
    { ...summary, name: "Closed", session: "Closed", live: false, inbox: null },
  ];
  const home = {
    ...boardFixture(effort), queue: [],
    inbox: [
      { kind: "merge", id: "pr:fixture", block: "block:writer", title: "Merge", text: "Review ready" },
      { kind: "done", id: "done:block:agent", block: "block:agent", title: "Done", text: "Ready",
        verdict: { verdict: "rejected", text: "", at: observedAt, done: null, by: null } },
    ],
  };
  const board = { ...home, revision: { host: "local", epoch: "fixture-epoch", sequence: 3, observedAt } };
  const handoff = { text: "# Handoff\n\nKeep exact whitespace.\n\n", at: observedAt, final: false };
  const { revision } = board;
  const details = { session: effort, sessionId: home.session, revision, engine: "serve",
    blocks: [], agents: [], asks: [], done: [], merge: [], progress: [], tickets: [], checkouts: [], checkoutTree: [],
    prs: [], prsStale: null, checkoutActions: {}, recorder: null, theme: "ansi-dark" };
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
      { id: "block:agent", title: "Done", subtitle: "Ready (rejected before: -)" },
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
  answers.board = { ...board, queue: [queueFixture(queued)] };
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
  }), { code: 1, stdout: "", stderr: "No confirmed queue claim.\n" });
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
    ["--inspect", "project.inspect", { host: "local", key: '["local","/example"]', name: "Fixture",
      root: "/example", selected: "/example", known: null }],
    ["--provider", "project.provider", { agent: "codex", existing: false }],
    ["--git-state", "project.git", "plain"],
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
    const result = await promisify(execFile)(process.execPath, [cli, ...args], {
      cwd: dir, env: { ...env, REX_EFFORT_STATE: missing, EFFORT_TEST_LOCAL_SETUP: local }, timeout: 12_000,
    });
    assert.deepEqual(result, { stdout: "", stderr: "" }, args.join(" "));
  }
  assert.equal(existsSync(bootstrap), false, "snapshot commands never launch an engine");
  assert.match(readFileSync(local, "utf8"), /^board --effort Alias --dry-run --json$/m,
    "a managed Board read remains observational when it uses the private projection");

  async function verifyTerminalBoard(launcher: string, t: TestContext) {
    const worker = {
      id: "block:worker", name: "Review worker", role: "agent", folder: "Engine", state: "blocked", since: null,
      question: "Continue?", done: "", tickets: ["EFT-193"], prs: [], task: "", holds: [], ports: [],
      shared: [], unfinished: "", now: "", verdict: null, decision: "", placed: true, app: null, cwd: "/fixture",
      signalAt: observedAt, questionKey: "6".repeat(64),
    };
    answers["board.details"] = {
      ...details, blocks: [worker], agents: [worker.id], asks: [worker.id],
      workSources: { github: "ready", linear: "ready" },
    };
    answers["terminal.capture"] = { block: worker.id, text: "Screen from installed owner" };
    answers["board.focus"] = { ok: true };
    answers["board.itemAction"] = { ok: true };
    answers["terminal.detach"] = { status: "done", value: { moved: ["Detached Review worker"] } };
    requests.length = 0;

    const launch = join(dir, "board.sh");
    writeFileSync(launch, '#!/bin/sh\n/bin/stty cols 140 rows 36\nexec ' +
      [process.execPath, launcher, "-e", "Alias", "tui"].map(word => "'" + word.replaceAll("'", "'\\''") + "'").join(" ") + "\n", { mode: 0o700 });
    const mac = process.platform === "darwin";
    const argv = mac
      ? ["-c", [
        "set timeout -1",
        "spawn -noecho $env(EFFORT_TUI_LAUNCH)",
        "fconfigure stdin -blocking 0 -translation binary -buffering none",
        "fileevent stdin readable {if {[eof stdin]} {fileevent stdin readable {}} else {send -raw -- [read stdin]}}",
        "expect eof",
        "exit [lindex [wait] 3]",
      ].join("\n")]
      : ["-q", "-e", "-c", launch, "/dev/null"];
    const proc = spawn(mac ? "/usr/bin/expect" : "/usr/bin/script", argv, { env: { ...env, EFFORT_TUI_LAUNCH: launch }, cwd: dir });
    const exit = once(proc, "exit");
    let out = "";
    proc.stdout.on("data", bytes => { out += bytes.toString(); });
    proc.stderr.on("data", bytes => { out += bytes.toString(); });
    t.after(async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      await exit;
    });
    async function until(condition: () => boolean) {
      for (let tries = 0; tries < 300; tries++) {
        if (condition()) return;
        if (proc.exitCode !== null || proc.signalCode !== null) break;
        await delay(25);
      }
      assert.fail(out.slice(-1800));
    }

    await until(() => out.includes("ASK    Review worker   Continue?"));
    await until(() => out.includes("Screen from installed owner"));
    proc.stdin.write("j");
    await until(() => requests.some(([op]) => op === "board.focus"));
    proc.stdin.write("eProceed\r");
    await until(() => requests.some(([op]) => op === "board.itemAction"));
    assert.deepEqual(requests.find(([op]) => op === "board.itemAction"), ["board.itemAction", {
      effort, block: worker.id, kind: "ask", expected: worker.questionKey, reply: "Proceed",
    }]);
    proc.stdin.write("2s");
    await until(() => out.includes("Detached Review worker"));
    assert.deepEqual(requests.filter(([op]) => op === "terminal.detach").map(([, params]) => (params as { effort: string }).effort), [effort]);
    proc.stdin.write("1");

    const down = out.length;
    for (const socket of sockets) socket.write('{"engine":"typescript","link":"down","version":1}\n');
    await until(() => out.slice(down).includes("engine disconnected"));
    assert.match(out.slice(down), /Review worker/);
    const recovered = out.length;
    answers["board.details"] = { ...answers["board.details"] as object,
      revision: { ...revision, epoch: "replacement" }, blocks: [{ ...worker, name: "Latest worker" }] };
    // Destroy the old transport so discovery runs again with the replacement epoch.
    for (const socket of sockets) socket.destroy();
    await until(() => out.slice(recovered).includes("Latest worker"));
    proc.stdin.write("q");
    await until(() => out.includes("Press q again"));
    proc.stdin.write("q");
    assert.equal((await exit)[0], 0);
    assert.match(out, /\x1b\[\?1049l/);
    assert.equal(existsSync(bootstrap), false, "connected terminal reads and controls never start another owner");
  }

  await t.test("the installed terminal Board runs child actions and reconnects", async t => verifyTerminalBoard(cli, t));
  if (desktopEntry) await t.test("the desktop terminal Board runs child actions through its stable launcher", async t =>
    verifyTerminalBoard(desktopEntry, t));
}
