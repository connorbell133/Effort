#!/usr/bin/env node
// EFT-128 storage-only comparison. All writes and crash injection stay inside disposable directories.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, statfsSync } from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const script = fileURLToPath(import.meta.url);
const root = resolve(import.meta.dirname, "../../..");
const stateFixture = count => ({
  spawned: Object.fromEntries(Array.from({ length: count }, (_, i) => [
    "block:" + i, { name: "Example block " + i, dir: "/fixture/worktree-" + i, branch: "example-" + i, task: "x".repeat(96) },
  ])),
  verdicts: Object.fromEntries(Array.from({ length: count }, (_, i) => [
    "block:" + i, { verdict: "accepted", round: i, at: "2026-01-01T00:00:00Z" },
  ])),
  queue: [{ name: "Dependent", after: "block:0", after_name: "Example block 0", status: "queued", revision: 0 }],
});
const check = (state, events, receipt) => ({
  blocks: Object.keys(state.spawned).length, verdicts: Object.keys(state.verdicts).length, revision: state.queue[0].revision,
  notes: state.notes?.length ?? 0, actions: events.length, receipt: receipt?.outcome?.revision ?? null,
});

async function files(dir, backend, prototype, core, receipts) {
  const storage = backend.startsWith("spike-")
    ? await import(pathToFileURL(join(prototype, "mac-app/src/engine/core.ts"))) : core;
  const cfg = { state: join(dir, "state.json"), name: "Fixture", state_store: backend === "spike-sqlite" ? "sqlite" : "json" };
  return {
    seed(count) { core.writeJson(cfg.state, stateFixture(count)); },
    read(id) { return check(storage.loadState(cfg), core.actions(cfg), receipts.read(id)); },
    legacyEdit() { storage.updateState(cfg, state => state.notes.push("legacy edit")); },
    async write(id, atBoundary) {
      const revision = storage.updateState(cfg, state => ++state.queue[0].revision);
      if (atBoundary) await atBoundary();
      core.record(cfg, "benchmark", { request_id: id, revision });
      const releaseLock = await receipts.lock(id);
      assert.ok(releaseLock, "each synthetic request ID is unique");
      try { receipts.save(receipts.create(id, cfg.name, id, { phase: "done", revision })); }
      finally { releaseLock(); }
    },
    close() {},
  };
}

async function sqlite(dir, receipts) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS state (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS actions (revision INTEGER PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (request TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;
  `);
  const seedState = db.prepare("INSERT INTO state (kind, id, body) VALUES (?, ?, ?)");
  const readState = db.prepare("SELECT id, body FROM state WHERE kind = ?");
  const readQueue = db.prepare("SELECT revision FROM queue WHERE id = 1");
  const readActions = db.prepare("SELECT body FROM actions ORDER BY revision DESC LIMIT 200");
  const readReceipt = db.prepare("SELECT body FROM receipts WHERE request = ?");
  const amendQueue = db.prepare("UPDATE queue SET revision = revision + 1 WHERE id = 1 RETURNING revision");
  const addAction = db.prepare("INSERT INTO actions (revision, body) VALUES (?, ?)");
  const addReceipt = db.prepare("INSERT INTO receipts (request, body) VALUES (?, ?)");
  return {
    seed(count) {
      const fixture = stateFixture(count);
      db.exec("BEGIN IMMEDIATE");
      for (const kind of ["spawned", "verdicts"]) {
        for (const [id, row] of Object.entries(fixture[kind])) seedState.run(kind, id, JSON.stringify(row));
      }
      db.exec("INSERT INTO queue VALUES (1, 0); COMMIT");
    },
    read(id) {
      const state = Object.fromEntries(["spawned", "verdicts"].map(kind => [
        kind, Object.fromEntries(readState.all(kind).map(({ id, body }) => [id, JSON.parse(body)])),
      ]));
      const actionLog = readActions.all().map(({ body }) => JSON.parse(body));
      const receipt = readReceipt.get(id);
      return check({ ...state, queue: [readQueue.get()] }, actionLog, receipt ? JSON.parse(receipt.body) : null);
    },
    async write(id, atBoundary) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { revision } = amendQueue.get();
        if (atBoundary) await atBoundary();
        const action = { action: "benchmark", effort: "Fixture", at: new Date().toISOString(), by: null, request_id: id, revision };
        addAction.run(revision, JSON.stringify(action));
        addReceipt.run(id, JSON.stringify(receipts.create(id, "Fixture", id, { phase: "done", revision })));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close() { db.close(); },
  };
}

async function work([backend, dir, command, total, writer, prototype]) {
  if (command === "mirror-crash") {
    const { registerHooks } = await import("node:module");
    const spikeCore = pathToFileURL(join(prototype, "mac-app/src/engine/core.ts")).href;
    const statePath = JSON.stringify(join(dir, "state.json"));
    // This is the exact, audited spike's JSON mirror entry, reached after its SQLite transaction commits.
    const mirror = "export function writeJson(path: string, data: unknown, backup = false) {";
    registerHooks({ load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== spikeCore) return loaded;
      const source = loaded.source.toString();
      assert.ok(source.includes(mirror), "the recorded spike has a different mirror entry point");
      return { ...loaded, source: source.replace(mirror, mirror + `\nif (path === ${statePath}) process.kill(process.pid, "SIGKILL");`) };
    } });
  }
  // Both candidates pay for the same engine imports and serialize the same action and receipt fields.
  const core = await import("../../../engine/node/src/engine/core.ts");
  const { operationJournal } = await import("../../../engine/node/src/engine/operationJournal.ts");
  const receipts = operationJournal("benchmark", "receipts");
  const store = backend === "wal" ? await sqlite(dir, receipts) : await files(dir, backend, prototype, core, receipts);
  if (command === "seed") {
    store.seed(Number(total));
  } else if (command === "legacy-edit") {
    store.legacyEdit();
  } else if (command === "mirror-crash") {
    await store.write("unmirrored");
    assert.fail("the spike failed to reach the mirror crash point");
  } else if (command === "profile") {
    store.read("unset");
    process.send({ ready: true });
    await once(process, "message");
    const elapsed = [];
    for (let i = 0; i < Number(total); i++) {
      const start = performance.now();
      await store.write(`writer-${writer}-${i}`);
      elapsed.push(performance.now() - start);
    }
    process.send({ elapsed });
  } else if (command === "crash") {
    await store.write("interrupted", async () => {
      process.send({ boundary: true });
      await once(process, "message"); // The controller kills this process while the write is between steps.
    });
  } else {
    if (command === "recover") await store.write("recovered");
    process.send({ snapshot: store.read(writer) });
  }
  store.close();
  process.disconnect();
}

function child(backend, dir, command, total, writer, prototype) {
  const processHandle = fork(script, ["worker", backend, dir, command, String(total), String(writer), prototype], {
    env: {
      ...process.env, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir,
      REX_BLOCK: "", REX_EFFORT_BY: "",
      REX_EFFORT_STATE_STORE: backend === "spike-sqlite" ? "sqlite" : "json",
    },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exit = once(processHandle, "exit");
  const timeout = setTimeout(() => processHandle.kill("SIGKILL"), 30_000);
  void exit.then(() => clearTimeout(timeout), () => clearTimeout(timeout));
  const receive = () => Promise.race([
    once(processHandle, "message").then(([message]) => message),
    exit.then(result => { throw Error(`${backend}/${command} exited while waiting for evidence: ${result}`); }),
  ]);
  return { handle: processHandle, exit, receive };
}

const round = value => Number(value.toFixed(3));
function distribution(values) {
  const ordered = values.toSorted((a, b) => a - b);
  const percentile = p => round(ordered[Math.ceil(ordered.length * p) - 1]);
  return { n: ordered.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

async function main() {
  const { values } = parseArgs({
    options: { records: { type: "string", default: "512" }, operations: { type: "string", default: "24" },
      repeats: { type: "string", default: "3" }, prototype: { type: "string" } },
  });
  const records = Number(values.records), operations = Number(values.operations), repeats = Number(values.repeats);
  for (const n of [records, operations, repeats]) assert.ok(Number.isSafeInteger(n) && n > 0);
  const prototype = values.prototype ? realpathSync(values.prototype) : "";
  const backends = prototype ? ["json", "spike-json", "spike-sqlite", "wal"] : ["json", "wal"];
  const temp = mkdtempSync(join(tmpdir(), "effort-storage-"));
  const paths = () => mkdtempSync(join(temp, "run-"));
  const revision = checkout => execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const { DatabaseSync } = await import("node:sqlite");
  const probe = new DatabaseSync(":memory:");
  const sqliteVersion = probe.prepare("SELECT sqlite_version() AS version").get().version;
  probe.close();
  const running = new Set();
  const make = (backend, dir, command, total = 0, writer = "unset") => {
    const proc = child(backend, dir, command, total, writer, prototype);
    running.add(proc);
    void proc.exit.then(() => running.delete(proc), () => running.delete(proc));
    return proc;
  };
  const seeded = async backend => {
    const dir = paths();
    const loader = make(backend, dir, "seed", records);
    assert.deepEqual(await loader.exit, [0, null]);
    return dir;
  };
  const read = async (backend, dir, id) => {
    const reader = make(backend, dir, "read", 0, id);
    const value = await reader.receive();
    assert.deepEqual(await reader.exit, [0, null]);
    return value.snapshot;
  };
  try {
    const results = {};
    for (const backend of backends) {
      const coldReadMs = [], reopenReadMs = [];
      const write = { 1: { elapsed: [], throughput: [] }, 4: { elapsed: [], throughput: [] } };
      for (let run = 0; run < repeats; run++) {
        const coldDir = await seeded(backend);
        const start = performance.now();
        const cold = await read(backend, coldDir, "unset");
        assert.equal(cold.revision, 0);
        assert.equal(cold.blocks, records);
        assert.equal(cold.verdicts, records);
        coldReadMs.push(performance.now() - start);
        const reopenedAt = performance.now();
        assert.deepEqual(await read(backend, coldDir, "unset"), cold);
        reopenReadMs.push(performance.now() - reopenedAt);
        for (const writers of [1, 4]) {
          const dir = await seeded(backend);
          const processes = Array.from({ length: writers }, (_, i) => make(backend, dir, "profile", operations, i));
          for (const ready of await Promise.all(processes.map(proc => proc.receive()))) assert.deepEqual(ready, { ready: true });
          const returned = processes.map(proc => proc.receive());
          const started = performance.now();
          for (const proc of processes) proc.handle.send("write");
          const samples = await Promise.all(returned);
          write[writers].throughput.push(1000 * writers * operations / (performance.now() - started));
          write[writers].elapsed.push(...samples.flatMap(result => result.elapsed));
          for (const proc of processes) assert.deepEqual(await proc.exit, [0, null]);
          const final = await read(backend, dir, `writer-${writers - 1}-${operations - 1}`);
          assert.equal(final.revision, writers * operations);
          assert.equal(final.actions, Math.min(writers * operations, 200));
          assert.ok(final.receipt);
        }
      }
      const crashDir = await seeded(backend);
      const crashing = make(backend, crashDir, "crash");
      assert.deepEqual(await crashing.receive(), { boundary: true });
      crashing.handle.kill("SIGKILL");
      assert.deepEqual(await crashing.exit, [null, "SIGKILL"]);
      const recoveryStart = performance.now();
      const interrupted = await read(backend, crashDir, "interrupted");
      const recoveryReadMs = round(performance.now() - recoveryStart);
      assert.equal(interrupted.revision, backend === "wal" ? 0 : 1);
      assert.equal(interrupted.actions, 0);
      assert.equal(interrupted.receipt, null);
      const resumable = make(backend, crashDir, "recover", 0, "recovered");
      const recovered = (await resumable.receive()).snapshot;
      assert.deepEqual(await resumable.exit, [0, null]);
      assert.equal(recovered.revision, interrupted.revision + 1);
      assert.equal(recovered.actions, 1);
      assert.equal(recovered.receipt, recovered.revision);
      const result = {};
      for (const writers of [1, 4]) result[writers] = {
        writeMs: distribution(write[writers].elapsed), writesPerSecond: distribution(write[writers].throughput),
      };
      const fixtureFiles = Object.fromEntries(readdirSync(crashDir).filter(name => statSync(join(crashDir, name)).isFile())
        .map(name => [name, statSync(join(crashDir, name)).size]));
      results[backend] = {
        coldReadMs: distribution(coldReadMs), reopenReadMs: distribution(reopenReadMs), contention: result,
        recoveryReadMs, interrupted, recovered, fixtureFiles,
      };
    }
    let spikeRollback;
    if (prototype) {
      const dir = await seeded("spike-sqlite");
      const crashing = make("spike-sqlite", dir, "mirror-crash");
      assert.deepEqual(await crashing.exit, [null, "SIGKILL"]);
      const committed = await read("spike-sqlite", dir, "unmirrored");
      const legacy = await read("json", dir, "unmirrored");
      assert.equal(committed.revision, 1);
      assert.equal(legacy.revision, 0);
      const older = make("json", dir, "legacy-edit");
      assert.deepEqual(await older.exit, [0, null]);
      const afterLegacyEdit = await read("spike-sqlite", dir, "unmirrored");
      assert.equal(afterLegacyEdit.revision, legacy.revision);
      assert.equal(afterLegacyEdit.notes, legacy.notes + 1);
      spikeRollback = { committed, legacy, afterLegacyEdit };
    }
    console.log(JSON.stringify({
      host: { platform: platform(), kernel: release(), cpu: cpus()[0]?.model, logicalCpuCount: cpus().length,
        fsType: statfsSync(temp).type.toString(16), node: process.version, sqlite: sqliteVersion },
      revisions: { benchmark: revision(root), ...(prototype ? { spike: revision(prototype) } : {}) },
      workload: { records, operationsPerWriter: operations, repeats }, results, ...(spikeRollback ? { spikeRollback } : {}),
    }, null, 2));
  } finally {
    const children = [...running];
    for (const proc of children) proc.handle.kill("SIGKILL");
    await Promise.allSettled(children.map(proc => proc.exit));
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[2] === "worker") await work(process.argv.slice(3));
else await main();
