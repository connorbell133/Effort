import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadState, updateState } from "./core.ts";
import { guardDir } from "./ownership.ts";
import { closePlanned } from "./upkeep.ts";
import { UpkeepPlan } from "./upkeepPlan.ts";

async function until(ready: () => unknown, waitingFor: string) {
  for (let i = 0; i < 250; i++) {
    if (ready()) return;
    await delay(20);
  }
  throw Error("Timed out waiting for " + waitingFor);
}

test("archive waits for a publisher that owns the guard lock before its directory exists", { timeout: 20_000 }, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-guard-close-")));
  const checkout = join(dir, "checkout");
  const ownHooks = join(dir, "original-hooks");
  const state = join(dir, "state", "state.json");
  const cfg = { name: "fixture", session: "fixture", state };
  const paused = join(dir, "publisher-paused"), resume = join(dir, "resume-publisher"), bin = join(dir, "bin");
  const registry = guardDir(join(dir, "state"), checkout);
  let worker: ReturnType<typeof spawn> | undefined;
  let workerExit: Promise<unknown> | undefined;
  t.after(async () => {
    if (worker) {
      writeFileSync(resume, "");
      worker.kill("SIGTERM");
      await workerExit;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  execFileSync(git, ["init", "-q", "-b", "main", checkout]);
  execFileSync(git, ["-C", checkout, "config", "extensions.worktreeConfig", "true"]);
  execFileSync(git, ["-C", checkout, "config", "--worktree", "core.hooksPath", ownHooks]);
  updateState(cfg, st => {
    st.checkout_policy = { [checkout]: {
      "block:a": { role: "writer", name: "A", owns: ["src"] },
      "block:b": { role: "helper", name: "B", owns: [] },
    } };
  });
  const offline = { sid: null, blocks: [] };
  const preview = new UpkeepPlan(state);
  await closePlanned(cfg, offline, preview, () => []);
  assert.ok(preview.preview.resources.some(item => item.label === checkout));

  // The subprocess pauses in Git after syncGuard has read the persisted policy under its publication flock.
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    const run = () => process.exit(require("node:child_process").spawnSync(${JSON.stringify(git)}, args, { stdio: "inherit" }).status ?? 1);
    if (args.includes("extensions.worktreeConfig")) {
      fs.writeFileSync(${JSON.stringify(paused)}, "");
      const continueWhenReady = () => fs.existsSync(${JSON.stringify(resume)}) ? run() : setTimeout(continueWhenReady, 10);
      continueWhenReady();
    } else run();
  `, { mode: 0o700 });
  const module = new URL("./sharedCheckouts.ts", import.meta.url).href;
  const code = `const { syncGuard } = await import(${JSON.stringify(module)});
    await syncGuard(${JSON.stringify(cfg)}, ${JSON.stringify(checkout)}, { texts: {} });`;
  worker = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: dir, env: {
    ...process.env, HOME: dir, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, PATH: bin + ":" + process.env.PATH,
  }, stdio: "inherit" });
  workerExit = once(worker, "exit");
  await until(() => existsSync(paused), "the publisher under the guard lock");
  assert.equal(existsSync(registry), false);

  const confirmed = new UpkeepPlan(state, preview.preview.resources);
  let completed = false;
  const closing = closePlanned(cfg, offline, confirmed, () => []).then(() => { completed = true; });
  await until(() => loadState(cfg).closed, "the durable archive commit");
  assert.equal(loadState(cfg).checkout_policy, undefined);
  assert.equal(completed, false, "archive waits for the unpublished guard");
  writeFileSync(resume, "");
  assert.deepEqual(await workerExit, [0, null]);
  await closing;

  const hooks = execFileSync(git, ["-C", checkout, "config", "--worktree", "--get", "core.hooksPath"], { encoding: "utf8" }).trim();
  assert.equal(hooks, ownHooks);
  assert.equal(existsSync(registry), false);
  assert.ok(confirmed.finish().resources.some(item => item.label === checkout && item.status === "applied"));
});
