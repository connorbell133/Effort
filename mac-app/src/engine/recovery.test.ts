import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync("/tmp/rex-recovery-");
process.env.REX_EFFORT_HOME = join(dir, "home");
process.env.REX_EFFORT_STATE = join(dir, "state");
const core = await import("./core.ts"),
  { loadBurst } = await import("./burst.ts"),
  { doctor } = await import("./model.ts");
const { acquireLock, actions, keptStates, loadConfig, loadConfigs, loadState, lockOwner, readJson, readState, updateState, withLock, writeJson } = core;
after(() => rmSync(dir, { recursive: true, force: true }));

const efforts = join(dir, "home", "efforts");
function effort(name: string) {
  mkdirSync(efforts, { recursive: true });
  writeFileSync(join(efforts, name + ".json"), JSON.stringify({ session: name.toUpperCase() }));
  return loadConfig(name);
}
const damaged: Record<string, string> = {
  empty: "",
  truncated: '{\n  "spawned": {\n    "block:a": {\n      "na',
  zeroed: "\0".repeat(64),
  merge: "<<<<<<< HEAD\n{}\n",
  "not an object": "[]",
  trailing: "{}}",
};

test("a damaged state file is read from its last good copy, set aside, and rewritten by the next update", () => {
  for (const [kind, text] of Object.entries(damaged)) {
    const cfg = effort("heal-" + kind.replaceAll(" ", "-"));
    updateState(cfg, (st) => {
      st.spawned["block:a"] = { name: "one" };
      st.mine = [1];
    });
    updateState(cfg, (st) => st.notes.push("the write the damage took"));
    writeFileSync(cfg.state, text);

    // Reading recovers without touching the disk, for a Board or a serve that only looks.
    const read = readState(cfg);
    assert.equal(read.source, "backup", kind);
    assert.ok(read.damage, kind);
    assert.equal(loadState(cfg).spawned["block:a"].name, "one", kind);
    assert.deepEqual(loadState(cfg).mine, [1], kind);
    assert.equal(readFileSync(cfg.state, "utf8"), text, kind);
    assert.match(doctor(cfg, new Set([cfg.session]), [], false).join("\n"), /state file .* is damaged .*last good copy/, kind);

    updateState(cfg, (st) => st.notes.push("after"));
    assert.deepEqual(readState(cfg).damage, null, kind);
    assert.deepEqual(loadState(cfg).notes, ["after"], kind);
    assert.equal(loadState(cfg).spawned["block:a"].name, "one", kind);
    const kept = keptStates(cfg);
    assert.equal(kept.length, 1, kind);
    assert.equal(readFileSync(kept[0]!, "utf8"), text, kind);
    const log = actions(cfg).find((a) => a.action === "state_recovered");
    assert.deepEqual([log?.source, log?.kept], ["backup", kept[0]], kind);
    assert.match(doctor(cfg, new Set([cfg.session]), [], false).join("\n"), /state was recovered from a damaged file/, kind);
  }
});

test("damaged state with no backup starts empty and keeps the damaged file; a missing file is a new effort", () => {
  const cfg = effort("nobackup");
  assert.deepEqual(readState(cfg), { st: loadState(cfg), damage: null, source: "file" });
  mkdirSync(join(dir, "state", "nobackup"), { recursive: true });
  writeFileSync(cfg.state, "partial");
  assert.equal(readState(cfg).source, "empty");
  updateState(cfg, (st) => st.notes.push("n"));
  assert.deepEqual(loadState(cfg).notes, ["n"]);
  assert.equal(readFileSync(keptStates(cfg)[0]!, "utf8"), "partial");
});

test("a state key of the wrong type is repaired instead of losing writes silently", () => {
  const cfg = effort("shape");
  mkdirSync(join(dir, "state", "shape"), { recursive: true });
  // A list takes a string key in memory and drops it when written: the burst record vanished without an error.
  writeFileSync(cfg.state, JSON.stringify({ spawned: [], notes: {}, holds: "x", transcripts: { "block:a": { session_id: "s" } }, mine: 1 }));
  assert.match(readState(cfg).damage!, /spawned, holds, notes/);
  updateState(cfg, (st) => {
    st.spawned["block:z"] = { name: "z" };
    st.notes.push("n");
  });
  const st = JSON.parse(readFileSync(cfg.state, "utf8"));
  assert.deepEqual([st.spawned, st.notes, st.holds, st.transcripts["block:a"].session_id, st.mine], [{ "block:z": { name: "z" } }, ["n"], {}, "s", 1]);
  assert.equal(keptStates(cfg).length, 1);
});

test("a backup is never replaced by a damaged file, and recoveries keep only the last five damaged copies", () => {
  const cfg = effort("rotate");
  updateState(cfg, (st) => st.notes.push("good"));
  updateState(cfg, (st) => st.notes.push("newer"));
  for (let i = 0; i < 7; i++) {
    writeFileSync(cfg.state, "damage " + i);
    writeJson(cfg.state + ".other", {}); // unrelated writes leave this backup alone
    assert.equal(readState(cfg).source, "backup");
    assert.ok(loadState(cfg).notes.includes("good"));
    updateState(cfg, (st) => st.notes.push("r" + i));
  }
  assert.equal(keptStates(cfg).length, 5);
  // A writer killed before its rename leaves a temporary file: the next write removes it once it is old.
  const orphan = join(dir, "state", "rotate", ".state.json.killed"),
    young = join(dir, "state", "rotate", ".state.json.writing");
  writeFileSync(orphan, "{");
  writeFileSync(young, "{");
  utimesSync(orphan, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  updateState(cfg, (st) => st.notes.push("tidy"));
  assert.deepEqual([existsSync(orphan), existsSync(young)], [false, true]);
});

test("an unreadable config names its file and backup, and never hides another effort", () => {
  const a = effort("alpha");
  effort("beta");
  for (const [kind, text] of Object.entries(damaged)) {
    writeFileSync(join(efforts, "beta.json"), text);
    assert.equal(loadConfig("ALPHA").name, "alpha", kind);
    assert.ok(loadConfigs().some((c) => c.name === "alpha") && !loadConfigs().some((c) => c.name === "beta"), kind);
    assert.throws(() => loadConfig("beta"), (e: Error) => e instanceof core.DamagedFile && e.message.startsWith(join(efforts, "beta.json") + ": "), kind);
    assert.match(doctor(a, new Set(["ALPHA"]), [], true).join("\n"), /effort config unreadable.*beta\.json/, kind);
  }
  writeJson(join(efforts, "beta.json"), { session: "BETA" });
  writeJson(join(efforts, "beta.json"), { session: "BETA", interval: 5 });
  writeFileSync(join(efforts, "beta.json"), "{");
  assert.throws(() => loadConfig("beta"), /last good copy is .*beta\.json\.bak/);
  assert.equal(readJson(join(efforts, "beta.json.bak")).session, "BETA");
  writeFileSync(join(efforts, "beta.json"), "﻿" + JSON.stringify({ session: "BETA" }));
  assert.equal(loadConfig("beta").session, "BETA");
});

test("a damaged burst.json fails with its path instead of a parser message or a missing section", () => {
  const path = join(dir, "home", "burst.json");
  assert.ok(Object.keys(loadBurst({}).profiles).length);
  for (const text of ["", "{", "null", "[]", '{"profiles":null}', '{"finish":[]}', '{"texts":"x"}'])  {
    writeFileSync(path, text);
    assert.throws(() => loadBurst({}), (e: Error) => e.message.startsWith(path + ": "), text);
  }
  writeFileSync(path, '{"default":null,"worktrees":"~/w"}');
  assert.equal(loadBurst({}).worktrees, "~/w");
});

test("a stuck lock holder is named after a bounded wait instead of blocking for ever", async () => {
  const path = join(dir, "state", "stuck.json.burst.lock");
  const release = (await acquireLock(path))!;
  try {
    assert.match(lockOwner(path), new RegExp("^pid " + process.pid + "\\b"));
    let began = Date.now();
    assert.throws(() => withLock(path, () => 0, 1), (e: Error) => e instanceof core.LockTimeout && e.message.includes("pid " + process.pid));
    assert.ok(Date.now() - began < 5000);
    began = Date.now();
    await assert.rejects(acquireLock(path, false, { wait: 0.3 }), core.LockTimeout);
    assert.ok(Date.now() - began < 5000);
    assert.equal(await acquireLock(path, true), null);
  } finally {
    release();
  }
  assert.equal(withLock(path, () => 7), 7);
});

test("a lock file removed while held becomes a new lock that excludes later callers, and a directory in its place says so", async () => {
  const path = join(dir, "state", "gone.lock");
  const first = (await acquireLock(path))!;
  rmSync(path);
  // The old holder still owns the removed file; the new file is the lock from here on.
  const second = (await acquireLock(path, true))!;
  assert.ok(existsSync(path));
  assert.equal(await acquireLock(path, true), null);
  first();
  second();
  mkdirSync(join(dir, "state", "dir.lock"));
  assert.throws(() => withLock(join(dir, "state", "dir.lock"), () => 0), /it is a directory/);
});
