import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
