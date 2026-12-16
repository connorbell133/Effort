import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadState, updateState } from "./core.ts";
import { closePlanned } from "./upkeep.ts";
import { UpkeepPlan } from "./upkeepPlan.ts";

/** An offline effort whose finished burst worked in a main checkout the person shares, with their files already in it. */
function sharedCheckout(t: test.TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-shared-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, "main");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  mkdirSync(main);
  git("init", "-q", "-b", "main");
  writeFileSync(join(main, ".gitignore"), "out/\n.DS_Store\n");
  git("add", ".gitignore");
  git("commit", "-q", "-m", "base");
  // The person's untracked report folder and build output, there before the burst started.
  mkdirSync(join(main, "live-rex-check-1"));
  writeFileSync(join(main, "live-rex-check-1", "report.json"), "{}");
  mkdirSync(join(main, "out"));
  writeFileSync(join(main, "out", "index.html"), "v1");
  const state = join(dir, "state", "state.json");
  const cfg = { name: "fixture", session: "fixture", state };
  updateState(cfg, st => {
    st.spawned["block:qa"] = {
      name: "qa-sweep-b", dir: main, at: new Date().toISOString(), parent: "block:planner",
      start: { head: git("rev-parse", "HEAD"), dirty: ["live-rex-check-1/report.json"] },
    };
  });
  const offline = { sid: null, blocks: [] };
  const preview = async () => {
    const plan = new UpkeepPlan(state);
    await closePlanned(cfg, offline, plan, () => []);
    return plan;
  };
  const confirm = async (plan: UpkeepPlan) => {
    const confirmed = new UpkeepPlan(state, plan.preview.resources);
    await closePlanned(cfg, offline, confirmed, () => []);
    return confirmed.finish();
  };
  return { main, cfg, preview, confirm };
}

test("archive applies when a shared checkout's build output and the person's files change after the preview", async (t) => {
  const f = sharedCheckout(t);
  const plan = await f.preview();
  assert.ok(!plan.preview.lines.some(line => line.includes("live-rex-check")), plan.preview.lines.join("\n"));
  assert.ok(!plan.preview.lines.some(line => line.startsWith("uncommitted")));

  // A renderer rebuild, Finder and the person's own report: none of it is the burst's, and archive touches none of it.
  writeFileSync(join(f.main, "out", "index.html"), "v2");
  writeFileSync(join(f.main, "out", "chunk.js"), "x");
  writeFileSync(join(f.main, ".DS_Store"), "finder");
  writeFileSync(join(f.main, "live-rex-check-1", "report.json"), '{"again":true}');

  const result = await f.confirm(plan);
  assert.ok(result.resources.some(item => item.label === "fixture effort" && item.status === "applied"), JSON.stringify(result));
  assert.ok(loadState(f.cfg).closed);
  // Its closed chat still knows which burst started it.
  assert.equal(loadState(f.cfg).archived["block:qa"].parent, "block:planner");
});

test("archive lists a burst's own uncommitted files and stops when one changes after the preview", async (t) => {
  const f = sharedCheckout(t);
  writeFileSync(join(f.main, "notes.md"), "the burst's");
  const plan = await f.preview();
  assert.ok(plan.preview.lines.includes(`uncommitted in qa-sweep-b (${f.main}): ?? notes.md`), plan.preview.lines.join("\n"));

  writeFileSync(join(f.main, "notes.md"), "the burst's, still being written");
  const result = await f.confirm(plan);
  assert.deepEqual(result.resources.map(item => [item.label, item.status, item.reason]),
    [["fixture effort", "stale", "it changed since the preview"]]);
  assert.equal(loadState(f.cfg).closed, undefined);
});
