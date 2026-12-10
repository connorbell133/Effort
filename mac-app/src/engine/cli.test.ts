import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { root } from "./core.ts";

test("installed CLI updates existing efforts, notes, and hook signals with only Node on PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-cli-"));
  try {
    const home = join(dir, "efforts");
    mkdirSync(home);
    symlinkSync(process.execPath, join(dir, "node"));
    const cfg = join(home, "example.json"),
      state = join(dir, "existing.json");
    writeFileSync(cfg, JSON.stringify({ session: "Example", state }));
    writeFileSync(state, JSON.stringify({ spawned: { "block:me": { name: "worker" } }, notes: ["old note"] }));
    const env = { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_BLOCK: "block:me" };
    const bin = join(root, "bin/rex-effort");
    const cli = (...args: string[]) => execFileSync(bin, ["-e", cfg, ...args], { env, encoding: "utf8" }).trim();
    assert.deepEqual(JSON.parse(cli("note", "--json")), [{ n: 1, at: null, text: "old note" }]);
    assert.equal(JSON.parse(cli("note", "second", "--json"))[0].n, 2);
    assert.match(cli("ask", "ready?"), /recorded for worker/);
    assert.match(readFileSync(join(dir, "actions.jsonl"), "utf8"), /ready\?/);
    cli("config", "set", "burst.profiles.worker.model", "model-test");
    assert.equal(JSON.parse(readFileSync(cfg, "utf8")).burst.profiles.worker.model, "model-test");
    cli("config", "unset", "burst.profiles.worker.model");
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(cfg, "utf8")), "burst"), false);
    assert.notEqual(spawnSync(bin, ["archive", "--yes", "--unknown"], { env }).status, 0);
    assert.equal(spawnSync(bin, ["transcript"], { env, input: "bad hook" }).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cross-effort sends retain the source in both logs and only deliver once", () => {
  const dir = mkdtempSync(join(tmpdir(), "effort-send-"));
  try {
    const source = { host: "local", effort: "startup", block: "block:worker" };
    mkdirSync(join(dir, "efforts"));
    for (const name of ["lead", "startup"]) {
      mkdirSync(join(dir, name));
      const state = join(dir, name, "state.json");
      writeFileSync(join(dir, "efforts", name + ".json"), JSON.stringify({ session: name, state }));
      writeFileSync(state, JSON.stringify({ transcripts: name === "startup"
        ? { [source.block]: { kind: "codex", session_id: "exact-thread" } } : {} }));
    }
    symlinkSync(process.execPath, join(dir, "node"));
    const fake = join(dir, "rex");
    const calls = join(dir, "calls");
    writeFileSync(fake, `#!${process.execPath}
      const args = process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(calls)}, args[0] + "\\n");
      if (args[0] === "session") console.log(JSON.stringify({ sessions: [{ session_id: "session:startup", label: "startup" }] }));
      else if (args[0] === "do") {
        const q = JSON.parse(args.at(-1));
        const answer = q.sid ? { blocks: [{ block: { block_id: "block:lead", creator_name: "com.superlogical.terminal", label: "Orchestrator" } }] }
          : { sid: "session:lead", here: q.block ? "session:startup" : undefined };
        console.log(JSON.stringify(answer));
      }`);
    chmodSync(fake, 0o700);
    const env = { PATH: dir, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir };
    const send = (vars: NodeJS.ProcessEnv) => execFileSync(join(root, "bin/rex-effort"),
      ["-e", "lead", "send", "Orchestrator", "status"], { env: { ...env, ...vars } });
    send({ REX_BLOCK: source.block });
    send({ CODEX_THREAD_ID: "exact-thread" });
    send({ CODEX_THREAD_ID: "unknown" });
    send({ REX_EFFORT_BY: "app", CODEX_THREAD_ID: "exact-thread" });
    const receipts = (name: string) => readFileSync(join(dir, name, "actions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const incoming = receipts("lead"), outgoing = receipts("startup");
    assert.deepEqual(incoming.map(row => [row.by, row.source]), [[null, source], [null, source], [null, undefined], ["app", undefined]]);
    assert.deepEqual(outgoing.map(row => [row.effort, row.block, row.by, row.source]),
      Array(2).fill(["lead", "block:lead", source.block, source]));
    assert.equal(readFileSync(calls, "utf8").split("\n").filter(c => c === "send").length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
