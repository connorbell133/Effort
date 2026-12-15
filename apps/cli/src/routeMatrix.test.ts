import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { installCli, queue, routeFixture } from "../scripts/route-matrix-fixture.mjs";

const text = (path: string) => readFile(path, "utf8");
let install: string;

before(async t => {
  install = await installCli(t);
});

test("the installed catalog assigns every published command to its owner policy and handler", async t => {
  const f = await routeFixture(t, install);
  const { commandRoutes } = await import(pathToFileURL(join(install, "src", "commandRoutes.ts")).href);
  const catalog = JSON.parse(await text(join(install, "src", "commands.json")));
  const expected = {
    local: {
      offline: "config doctor live new open recorder-add scorecard serve supervise transcript",
    },
    existing: {
      snapshot: "archived blocks board checkouts handoff inbox portfolio tickets",
      terminal: "capture",
      init: "init",
      project: "note project-config",
      configuration: "profiles project-lead prompt settings",
      touch: "touched",
    },
    bootstrap: {
      checkout: "abandon catch-up changed checkpoint detach fork hold holds merge-back place port release service switch writer",
      review: "accept reject",
      cleanup: "archive close reopen retire sweep",
      signal: "ask done send wait",
      burst: "burst",
      delivery: "checks pr proof record record-blocked recorded",
      terminal: "key",
      kickoff: "kickoff",
      queue: "queue",
      tui: "tui",
    },
  };
  const expectedRoutes = Object.fromEntries(Object.entries(expected).flatMap(([owner, handlers]) =>
    Object.entries(handlers).flatMap(([handler, names]) => names.split(" ").map(name => [name, { owner, handler }]))));
  assert.deepEqual(Object.keys(expectedRoutes).sort(), Object.keys(catalog).sort());
  assert.deepEqual(commandRoutes, expectedRoutes);

  const result = await f.call(["--help"], { environment: { PATH: f.emptyPath } });
  assert.deepEqual([result.code, result.stderr], [0, ""]);
  for (const command of Object.keys(catalog))
    assert.ok(result.stdout.split("\n").some(line => line.trimStart().startsWith(command + " ")), command);
  assert.deepEqual(await f.local(), []);
  assert.deepEqual(await f.launched(), []);
});

test("with no owner, board stays a read, doctor is local and hold starts a disjoint executable", async t => {
  const f = await routeFixture(t, install);
  const environment = { REX_EFFORT_ENGINE_EXECUTABLE: f.bootstrap };
  const board = await f.call(["-e", "Matrix", "board", "--json"], { environment });
  assert.deepEqual([board.code, board.stderr], [37, "private board\n"]);
  assert.deepEqual((await f.local())[0].args, ["board", "--effort", "Matrix", "--dry-run", "--json"]);
  const doctor = await f.call(["-e", "Matrix", "doctor", "--json"], { environment });
  assert.deepEqual([doctor.code, doctor.stderr, JSON.parse(doctor.stdout)], [0, "", { problems: ["fixture diagnosis"] }]);
  assert.deepEqual(await f.launched(), []);

  const unavailable = await f.call(["-e", "Matrix", "board", "--json"], {
    environment: { ...environment, PATH: f.emptyPath },
  });
  assert.equal(unavailable.code, 1);
  assert.equal(unavailable.stdout, "");
  assert.match(unavailable.stderr, /rex-effort-engine/);
  assert.deepEqual(await f.launched(), []);

  const unavailableHold = await f.call(["-e", "Matrix", "hold", "db:matrix"], { environment: { PATH: f.emptyPath } });
  assert.deepEqual([unavailableHold.code, unavailableHold.stdout, unavailableHold.stderr], [1, "",
    "Install rex-effort-engine on PATH or start the Effort engine before running this command.\n"]);
  assert.deepEqual(await f.launched(), []);

  const hold = await f.call(["-e", "Matrix", "hold", "db:matrix"], {
    environment: { ...environment, PATH: f.emptyPath },
  });
  assert.deepEqual([hold.code, hold.stdout, hold.stderr], [0, "starter holds db:matrix\n", ""]);
  const [launch, discovery, ...requests] = await f.launched();
  assert.deepEqual(launch, { argv: ["serve", "--connect"] });
  assert.deepEqual(discovery, { op: "ping" });
  assert.deepEqual(requests.filter(({ op }) => op !== "ping"), [{ op: "caller.resolve" }, { op: "checkout.hold" }]);
  assert.deepEqual((await f.local()).map(({ args }) => args[0]), ["board", "doctor"]);
});

test("under isolated Git and XDG settings, a healthy owner handles reads and queue writes without an executable", async t => {
  const f = await routeFixture(t, install);
  await f.listen();
  const environment = { ...f.isolation, PATH: f.emptyPath, REX_EFFORT_ENGINE_EXECUTABLE: join(f.emptyPath, "missing") };
  const call = (args: string[]) => f.call(["-e", "Matrix", ...args], { environment });
  const board = await call(["board", "--json"]);
  assert.deepEqual([board.code, board.stderr], [0, ""]);
  assert.deepEqual(JSON.parse(board.stdout).queue, queue);
  for (const [args, expected] of [
    [["queue", "start", "Next"], "started Next\n"],
    [["queue", "cancel", "Next"], "cancelled Next\n"],
    [["queue", "move", "Next", "1", "--json"], JSON.stringify(queue) + "\n"],
    [["queue", "--json"], JSON.stringify(queue) + "\n"],
  ] as const) {
    const result = await call([...args]);
    assert.deepEqual([result.code, result.stdout, result.stderr], [0, expected, ""], args.join(" "));
  }
  const edits = f.requests.filter(row => /^queue\.(start|cancel|move)$/.test(row.op));
  assert.deepEqual(edits.map(({ op }) => op), ["queue.start", "queue.cancel", "queue.move"]);
  for (const { params } of edits)
    assert.deepEqual([params.expectedQueueId, params.expectedAfter], ["known-queue-row", "block:previous"]);

  const burst = await call(["burst", "--after=block:previous", "--approved", "--name", "Queued", "--", "fixture"]);
  assert.deepEqual([burst.code, burst.stderr, burst.stdout], [0, "",
    "queued Queued after Previous: it starts in its checkout once rex-effort accept Previous\n"]);
  const created = f.requests.filter(row => row.op === "burst.create");
  assert.equal(created.length, 1);
  assert.deepEqual([created[0].params.effort, created[0].params.after], ["Matrix", "block:previous"]);
  assert.deepEqual(await f.local(), []);
  assert.deepEqual(await f.launched(), []);
});

test("an interrupted managed mutation is never replayed with a local helper available", async t => {
  const f = await routeFixture(t, install);
  await f.listen();
  f.owner.drop = "queue.cancel";
  const lost = await f.call(["-e", "Matrix", "queue", "cancel", "Next"], { environment: f.isolation });
  assert.equal(lost.code, 1);
  assert.equal(lost.stdout, "");
  assert.match(lost.stderr, /Check the queue/);
  assert.deepEqual(f.requests.filter(row => row.op !== "ping").map(row => row.op), ["caller.resolve", "board", "queue.cancel"]);
  assert.deepEqual(await f.local(), []);
  assert.deepEqual(await f.launched(), []);
});

test("local hooks preserve binary stdin, status and signal forwarding with a healthy owner", async t => {
  const f = await routeFixture(t, install);
  await f.listen();
  const input = Buffer.from([0, 255, 10, 65]);
  const output = await f.call(["transcript"], { input });
  assert.deepEqual([output.code, output.stderr, output.raw], [37, "private transcript\n", input]);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    const { child, done } = f.start(["transcript"], { environment: { MATRIX_SIGNAL: "1" }, input: null });
    const lines = createInterface({ input: child.stdout });
    try {
      assert.equal((await once(lines, "line", { signal: AbortSignal.timeout(10_000) }))[0], "ready");
      child.kill(signal);
      const result = await done;
      assert.deepEqual([result.code, result.signal, result.stdout, result.stderr], [code, null, "ready\n" + signal + "\n", ""]);
    } finally {
      lines.close();
      child.stdin.end();
    }
  }
  assert.equal(f.owner.connections, 0);
});

test("caller-local tools preserve environment and explicit configuration stays local", async t => {
  const f = await routeFixture(t, install);
  await f.listen();
  const codex = join(f.caller, "codex");
  await mkdir(codex);
  for (const environment of [f.isolation, { CODEX_HOME: codex }]) {
    const preflight = await f.call(["-e", "Matrix", "burst", "--check", "--approved", "--dir", "."], { environment });
    assert.deepEqual([preflight.code, preflight.stderr], [37, "private burst\n"]);
  }
  const local = await f.call(["-e", "./isolated.json", "hold", "db:matrix"]);
  assert.deepEqual([local.code, local.stderr], [37, "private hold\n"]);
  assert.equal(f.owner.connections, 0);
  const [burst, toolBurst, hold] = await f.local();
  assert.deepEqual([burst.burst, burst.xdg, burst.git, burst.cwd], ["1", f.isolation.XDG_CONFIG_HOME, f.isolation.GIT_CONFIG_GLOBAL, f.caller]);
  assert.deepEqual([toolBurst.burst, toolBurst.codex, toolBurst.cwd], ["1", codex, f.caller]);
  assert.deepEqual([hold.direct, hold.args], ["1", ["hold", "--effort", "./isolated.json", "db:matrix"]]);
});

test("managed mutations refuse when a healthy owner cannot select a caller", async t => {
  const f = await routeFixture(t, install);
  f.owner.selected = null;
  await f.listen();
  for (const args of [
    ["queue", "start", "Next"],
    ["queue", "cancel", "Next"],
    ["queue", "move", "Next", "1"],
    ["queue", "defer", "block:worker", "--after", "block:previous"],
    ["burst", "--after=block:previous", "--approved", "--name", "Queued", "--", "fixture"],
    ["hold", "db:matrix"],
    ["accept", "block:worker"],
    ["send", "block:worker", "fixture"],
    ["close", "--yes"],
  ]) {
    f.requests.length = 0;
    // Cleanup selects a caller-local route when Git or XDG settings are supplied.
    const environment = args[0] === "close" ? undefined : f.isolation;
    const result = await f.call(["-e", "Matrix", ...args], { environment });
    assert.deepEqual([result.code, result.stdout, result.stderr], [1, "",
      "Select a configured effort with -e before running this command.\n"], args.join(" "));
    assert.deepEqual(f.requests.map(row => row.op), ["ping", "caller.resolve"], args.join(" "));
  }
  assert.deepEqual(await f.local(), []);
  assert.deepEqual(await f.launched(), []);
});

test("the real private helper cannot edit state after an owner refuses scope", async t => {
  const f = await routeFixture(t, install);
  f.owner.selected = null;
  await f.listen();
  const { row, readQueue } = await f.seedPrivateQueue();
  const result = await f.call(["-e", "Matrix", "queue", "cancel", "Next"], { environment: f.isolation });
  assert.deepEqual([result.code, result.stdout, await readQueue()], [1, "", [row]]);
  assert.deepEqual(f.requests.map(row => row.op), ["ping", "caller.resolve"]);
});

test("an explicit canonical config may edit its local queue without contacting the owner", async t => {
  const f = await routeFixture(t, install);
  await f.listen();
  const { selected, readQueue } = await f.seedPrivateQueue();
  const result = await f.call(["-e", selected, "queue", "cancel", "Next"], { environment: f.isolation });
  assert.deepEqual([result.code, result.stdout, result.stderr, await readQueue()], [0, "cancelled Next\n", "", []]);
  assert.equal(f.owner.connections, 0);
});

test("queue edits with Rex down refuse with the scope diagnostic and send no wire requests", async t => {
  const f = await routeFixture(t, install);
  f.owner.link = "down";
  await f.listen();
  const options = { environment: f.isolation };
  const result = await f.call(["-e", "Matrix", "queue", "cancel", "Next"], options);
  assert.deepEqual([result.code, result.stdout, result.stderr], [1, "", "Matrix is not a configured effort\n"]);
  const configs = join(f.home, "efforts"), state = join(f.state, "canonical");
  await Promise.all([mkdir(configs), mkdir(state)]);
  const path = join(state, "state.json");
  const snapshot = JSON.stringify({ queue: [{ name: "Next", after: "block:previous" }] });
  await Promise.all([writeFile(join(configs, "canonical.json"), JSON.stringify({ session: "Matrix" })), writeFile(path, snapshot)]);
  for (const args of [["cancel", "Next"], ["move", "Next", "1"]]) {
    const result = await f.call(["-e", "Matrix", "queue", ...args], options);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Reconnect Rex before changing the queue/);
  }
  assert.equal(await text(path), snapshot);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await f.local(), []);
  assert.deepEqual(await f.launched(), []);
});
