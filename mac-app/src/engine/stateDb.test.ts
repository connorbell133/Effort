import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { interrupted, loadState, readState, updateState } from "./core.ts";
import { dbClose, dbPath } from "./stateDb.ts";

const dir = mkdtempSync("/tmp/rex-statedb-");
after(() => rmSync(dir, { recursive: true, force: true }));
function effort(name: string, json?: unknown) {
  mkdirSync(join(dir, name), { recursive: true });
  const cfg = { name, state: join(dir, name, "state.json"), state_store: "sqlite" };
  if (json !== undefined) writeFileSync(cfg.state, typeof json === "string" ? json : JSON.stringify(json));
  return cfg;
}
const mirror = (cfg: { state: string }) => JSON.parse(readFileSync(cfg.state, "utf8"));

test("the SQLite store takes in state.json, keeps unknown keys, and writes state.json back after each change", () => {
  const cfg = effort("import", { spawned: { "block:a": { name: "one" } }, notes: ["n"], mine: { deep: [1] }, closed: true, empty: {} });
  const st = loadState(cfg);
  assert.deepEqual([st.spawned["block:a"].name, st.notes, st.mine, st.closed, st.empty, st.holds], ["one", ["n"], { deep: [1] }, true, {}, {}]);
  assert.ok(existsSync(dbPath(cfg)));
  assert.equal(updateState(cfg, (s) => {
    s.spawned["block:b"] = { name: "two" };
    delete s.closed;
    s.notes.push("m");
    return 7;
  }), 7);
  const now = loadState(cfg);
  assert.deepEqual([Object.keys(now.spawned), now.notes, "closed" in now, now.mine], [["block:a", "block:b"], ["n", "m"], false, { deep: [1] }]);
  assert.deepEqual(mirror(cfg), JSON.parse(JSON.stringify(now)));
  // Nothing changed: nothing written.
  const before = readFileSync(cfg.state, "utf8");
  utimesSync(cfg.state, new Date(1e12), new Date(1e12));
  updateState(cfg, (s) => void s.notes.length);
  assert.equal(readFileSync(cfg.state, "utf8"), before);
});

test("an update that fails, or that turns a map into something else, stores none of its changes", () => {
  const cfg = effort("atomic", { spawned: { "block:a": { name: "one" } } });
  assert.throws(() => updateState(cfg, (s) => {
    s.spawned["block:b"] = { name: "two" };
    s.holds["block:b"] = ["x"];
    throw new Error("killed half way");
  }), /killed half way/);
  assert.throws(() => updateState(cfg, (s) => {
    s.notes.push("kept?");
    s.spawned = ["block:b"];
  }), /not the expected type: spawned/);
  const st = loadState(cfg);
  assert.deepEqual([Object.keys(st.spawned), st.holds, st.notes], [["block:a"], {}, []]);
});

test("a state.json written by something else is taken in again; a damaged one never replaces the database", () => {
  const cfg = effort("resync", { notes: ["a"] });
  updateState(cfg, (s) => s.notes.push("b"));
  writeFileSync(cfg.state, JSON.stringify({ notes: ["from the JSON store"], spawned: { "block:z": {} } }));
  assert.deepEqual([loadState(cfg).notes, Object.keys(loadState(cfg).spawned)], [["from the JSON store"], ["block:z"]]);
  for (const text of ["", '{"notes": ["a', "[]", "\0\0\0\0"]) {
    writeFileSync(cfg.state, text);
    assert.deepEqual(loadState(cfg).notes, ["from the JSON store"], JSON.stringify(text));
    assert.equal(readState(cfg).damage, null);
  }
  updateState(cfg, (s) => s.notes.push("c"));
  assert.deepEqual(mirror(cfg).notes, ["from the JSON store", "c"]);
});

test("a damaged database is set aside and rebuilt from state.json", () => {
  for (const [kind, damage] of Object.entries({ garbage: "this is not a database at all, not even close".repeat(40), empty: "", cut: null })) {
    const cfg = effort("rebuild-" + kind, { spawned: { "block:a": { name: "one" } } });
    updateState(cfg, (s) => s.notes.push("kept"));
    dbClose(cfg);
    const path = dbPath(cfg);
    for (const side of ["-wal", "-shm"]) rmSync(path + side, { force: true });
    writeFileSync(path, damage ?? readFileSync(path).subarray(0, 700));
    assert.deepEqual([loadState(cfg).spawned["block:a"].name, loadState(cfg).notes], ["one", ["kept"]], kind);
    updateState(cfg, (s) => s.notes.push("after"));
    assert.deepEqual(loadState(cfg).notes, ["kept", "after"], kind);
    if (kind !== "empty") assert.equal(readdirSync(join(dir, "rebuild-" + kind)).filter((f) => f.startsWith("state.db.damaged-") && !/-(wal|shm)$/.test(f)).length, 1, kind);
    dbClose(cfg);
  }
});

test("writers in separate processes, killed at random, lose no committed update and leave a readable state", async () => {
  const cfg = effort("storm");
  const script = `
    const { updateState } = await import(${JSON.stringify(new URL("./core.ts", import.meta.url).href)});
    const cfg = ${JSON.stringify(cfg)}, id = process.argv.at(-1);
    for (let i = 0; ; i++) { updateState(cfg, (s) => { (s.count ??= {})[id] = (s.count[id] ?? 0) + 1; }); process.stdout.write("."); }`;
  const done: Record<string, number> = {};
  for (let round = 0; round < 3; round++) {
    const kids = ["w1", "w2", "w3"].map((id) => {
      const kid = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", script, id], { stdio: ["ignore", "pipe", "ignore"] });
      kid.stdout.on("data", (d: Buffer) => (done[id] = (done[id] ?? 0) + d.length));
      return kid;
    });
    await new Promise((r) => setTimeout(r, 1200));
    await Promise.all(kids.map((kid) => new Promise((r) => (kid.once("exit", r), kid.kill("SIGKILL")))));
    const count = loadState(cfg).count ?? {};
    // A writer prints after its commit: the state holds every update it reported, and at most the one it died in.
    for (const id of Object.keys(done)) assert.ok(count[id] === done[id] || count[id] === done[id]! + 1, `${id}: stored ${count[id]}, reported ${done[id]}`);
    for (const id of Object.keys(done)) done[id] = count[id];
    assert.deepEqual(mirror(cfg).count === undefined, false);
  }
  assert.ok(Object.values(done).reduce((a, b) => a + b, 0) > 6);
});

test("a burst whose process died while it started is listed until it is forgotten", () => {
  const cfg = effort("journal");
  updateState(cfg, (s) => {
    s.bursting.alive = { dir: "/w/alive", pid: process.pid, at: "2026-01-01T00:00:00Z" };
    s.bursting.dead = { dir: "/w/dead", branch: "dead", pid: 2 ** 22 + 12345, at: "2026-01-01T00:00:00Z" };
  });
  assert.deepEqual(interrupted(loadState(cfg)).map(([name, b]) => [name, b.branch]), [["dead", "dead"]]);
  updateState(cfg, (s) => void delete s.bursting.dead);
  assert.deepEqual(interrupted(loadState(cfg)), []);
});
