import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { acquireLock, loadState, updateState } from "./core.ts";
import { archiveCovers, closePlanned, type ArchiveView } from "./upkeep.ts";
import { applyUpkeep, cleanupWait } from "./upkeepOperation.ts";
import { UpkeepPlan, upkeepFingerprint } from "./upkeepPlan.ts";
import { rememberShown } from "./upkeepShown.ts";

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

/** A live effort with its orchestrator and one burst, both blocks in the Rex session the test controls. */
function liveEffort(t: test.TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-live-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state", "state.json");
  // An effort: it has a config (its path; the file itself is not read here).
  const cfg = { name: "fixture", session: "fixture", state, archive: join(dir, "archive"), _path: join(dir, "fixture.json") };
  const lead = { id: "block:lead", name: "lead", role: "orchestrator", cwd: dir, state: "working", since: "2026-12-16T05:00:00Z", pid: 1 };
  const burst = { id: "block:qa", name: "qa-s2-b1", role: "agent", cwd: dir, state: "idle", since: "2026-12-16T05:01:00Z", pid: 2 };
  updateState(cfg, st => { st.spawned["block:qa"] = { name: "qa-s2-b1", dir, at: "2026-12-16T05:01:00Z", parent: "block:lead" }; });
  let blocks: Record<string, unknown>[] = [lead, burst];
  const d = () => ({ sid: null, blocks });
  const preview = async () => {
    const plan = new UpkeepPlan(state);
    await closePlanned(cfg, d(), plan, () => blocks);
    return plan;
  };
  const confirm = async (plan: UpkeepPlan) => {
    const confirmed = new UpkeepPlan(state, plan.preview.resources);
    await closePlanned(cfg, d(), confirmed, () => blocks);
    return confirmed.finish();
  };
  return { cfg, lead, burst, preview, confirm, set: (next: Record<string, unknown>[]) => { blocks = next; } };
}
const outcome = (result: { resources: { label: string; status: string; reason?: string }[] }) =>
  result.resources.map(item => [item.label, item.status, item.reason ?? null]);

test("archive applies after the orchestrator retires a burst the preview listed (EFT-289)", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  assert.ok(plan.preview.lines.includes("would close qa-s2-b1 (agent)"), plan.preview.lines.join("\n"));

  // The orchestrator accepts the burst and retires it: its block closes and its record gains a verdict and an archive entry.
  f.set([{ ...f.lead, state: "idle", since: "2026-12-16T05:02:00Z" }]);
  updateState(f.cfg, st => {
    st.spawned["block:qa"].verdict = "accept";
    st.archived["block:qa"] = { name: "qa-s2-b1", closed_at: "2026-12-16T05:02:00Z" };
  });

  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "applied", null]]);
  assert.ok(loadState(f.cfg).closed);
  // The orchestrator's own archive entry for the burst stays as it wrote it.
  assert.equal(loadState(f.cfg).archived["block:qa"].closed_at, "2026-12-16T05:02:00Z");
});

test("an orchestrator's status flipping after the preview does not stop archive", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  f.set([{ ...f.lead, state: "idle", since: "2026-12-16T05:03:00Z" }, { ...f.burst, state: "working" }]);
  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "applied", null]]);
});

test("a block that started after the preview still stops archive", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  f.set([f.lead, f.burst, { id: "block:new", name: "qa-s2-b2", role: "agent", cwd: f.cfg.archive, state: "working" }]);
  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "stale", "it changed since the preview"]]);
  assert.equal(loadState(f.cfg).closed, undefined);
});

test("a burst recorded after the preview still stops archive", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  updateState(f.cfg, st => { st.spawned["block:later"] = { name: "later", at: "2026-12-16T05:04:00Z" }; });
  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "stale", "it changed since the preview"]]);
});

test("archive waits for another cleanup of the effort and reports one that outlasts the wait on each resource", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  const release = await acquireLock(join(dirname(f.cfg.state), "upkeep.lock"), true);
  assert.ok(release);
  t.after(() => release());
  const wait = cleanupWait.ms;
  cleanupWait.ms = 200;
  t.after(() => { cleanupWait.ms = wait; });
  const expected = plan.preview.resources.map(({ id, fingerprint }) => ({ id, fingerprint }));
  const result = await applyUpkeep(f.cfg, { effort: "fixture", action: "close" }, expected);
  assert.deepEqual(result.resources.map(item => [item.id, item.status, item.reason]),
    expected.map(({ id }) => [id, "stale", "another cleanup of this effort was still running"]));
  assert.deepEqual(result.lines, ["Another cleanup of this effort is still running. Preview again after it finishes."]);
  assert.equal(loadState(f.cfg).closed, undefined);
});

test("without the record of what the preview showed, archive needs the exact preview again", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  rmSync(join(dirname(f.cfg.state), "previews"), { recursive: true });
  f.set([f.lead]);
  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "stale", "it changed since the preview"]]);
});

test("a preview record that no longer matches its fingerprint is not trusted", async (t) => {
  const f = liveEffort(t);
  const plan = await f.preview();
  const dir = join(dirname(f.cfg.state), "previews");
  for (const name of readdirSync(dir)) {
    const shown = JSON.parse(readFileSync(join(dir, name), "utf8"));
    writeFileSync(join(dir, name), JSON.stringify({ ...shown, blocks: [...shown.blocks, "block:new"] }));
  }
  f.set([f.lead, f.burst, { id: "block:new", name: "new", role: "agent", cwd: f.cfg.archive }]);
  assert.deepEqual(outcome(await f.confirm(plan)), [["fixture effort", "stale", "it changed since the preview"]]);
});

test("a gone-effort Archive preview cannot authorize a reopened zero-block session", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-rebound-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { name: "fixture", session: "fixture", state: join(dir, "state.json") };
  writeFileSync(cfg.state, "{}");
  const gone = { sid: null, blocks: [] };
  const reopened = { sid: "fixture-reopened-session", blocks: [] };
  const forbidden = (): never => assert.fail("stale preview must not access an actual Rex session");
  const shown = new UpkeepPlan(cfg.state);
  await closePlanned(cfg, gone, shown, forbidden);
  const fresh = new UpkeepPlan(cfg.state);
  await closePlanned(cfg, reopened, fresh, forbidden);
  assert.ok(shown.preview.lines.includes("would mark it archived (its Rex session is already gone)"));
  assert.ok(fresh.preview.lines.includes("would kill the Rex session fixture"));
  assert.equal(shown.preview.resources.length, 1);
  assert.equal(fresh.preview.resources.length, 1);
  assert.equal(shown.preview.resources[0].id, fresh.preview.resources[0].id);
  assert.notEqual(shown.preview.resources[0].fingerprint, fresh.preview.resources[0].fingerprint);
  const previous = readFileSync(cfg.state);
  const apply = new UpkeepPlan(cfg.state, shown.preview.resources);
  await closePlanned(cfg, reopened, apply, forbidden);
  assert.deepEqual(apply.finish().resources.map(r => [r.status, r.reason]), [["stale", "it changed since the preview"]]);
  assert.deepEqual(readFileSync(cfg.state), previous);
  assert.equal(loadState(cfg).closed, undefined);
});

test("archive coverage accepts a shrinking shown session and refuses a replacement or legacy identity", () => {
  const shown: ArchiveView = { configuredSession: "session-a", session: "session-a", fixed: "fixed", blocks: ["a", "b"], bursts: ["a", "b"], uncommitted: ["file"] };
  const smaller = { ...shown, blocks: ["a"], bursts: ["a"], uncommitted: [] };
  assert.ok(archiveCovers(shown, smaller));
  assert.ok(archiveCovers(shown, { ...smaller, session: null, blocks: [] }));
  assert.ok(!archiveCovers(shown, { ...smaller, session: "session-b" }));
  const gone = { ...shown, session: null, blocks: [] };
  assert.ok(archiveCovers(gone, gone));
  assert.ok(!archiveCovers(gone, { ...gone, session: "session-b" }));
  assert.ok(!archiveCovers(gone, { ...gone, configuredSession: "session-b" }));
  const { session: _session, ...legacy } = gone;
  assert.ok(!archiveCovers(legacy as unknown as ArchiveView, gone));
});

test("a legacy saved Archive preview without observed session identity cannot confirm", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-legacy-preview-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { name: "fixture", session: "fixture", state: join(dir, "state.json") };
  writeFileSync(cfg.state, "{}");
  const gone = { sid: null, blocks: [] };
  const forbidden = (): never => assert.fail("legacy preview must not access Rex or perform Archive");
  const current = new UpkeepPlan(cfg.state);
  await closePlanned(cfg, gone, current, forbidden);
  const legacy = { fixed: upkeepFingerprint([null, false, []]), blocks: [], bursts: [], uncommitted: [] };
  const legacyFingerprint = current.fingerprintOf("close", legacy);
  assert.notEqual(current.preview.resources[0].fingerprint, legacyFingerprint);
  rememberShown(cfg, legacyFingerprint, legacy);
  const previous = readFileSync(cfg.state);
  const apply = new UpkeepPlan(cfg.state, [{ ...current.preview.resources[0], fingerprint: legacyFingerprint }]);
  await closePlanned(cfg, gone, apply, forbidden);
  assert.deepEqual(apply.finish().resources.map(r => [r.status, r.reason]), [["stale", "it changed since the preview"]]);
  assert.deepEqual(readFileSync(cfg.state), previous);
  assert.equal(loadState(cfg).closed, undefined);
});

test("a gone-effort Archive preview cannot confirm after the configured session is rebound and gone again", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "effort-archive-rebound-gone-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = { name: "fixture", session: "fixture", session_id: "session:fixture-old", state: join(dir, "state.json") };
  const rebound = { ...cfg, session_id: "session:fixture-new" };
  writeFileSync(cfg.state, "{}");
  const gone = { sid: null, blocks: [] };
  const forbidden = (): never => assert.fail("rebound preview must not access Rex or perform Archive");
  const shown = new UpkeepPlan(cfg.state);
  await closePlanned(cfg, gone, shown, forbidden);
  const fresh = new UpkeepPlan(cfg.state);
  await closePlanned(rebound, gone, fresh, forbidden);
  assert.deepEqual(shown.preview.lines, fresh.preview.lines);
  assert.equal(shown.preview.resources[0].id, fresh.preview.resources[0].id);
  assert.notEqual(shown.preview.resources[0].fingerprint, fresh.preview.resources[0].fingerprint);
  const previous = readFileSync(cfg.state);
  const apply = new UpkeepPlan(cfg.state, shown.preview.resources);
  await closePlanned(rebound, gone, apply, forbidden);
  assert.deepEqual(apply.finish().resources.map(r => [r.status, r.reason]), [["stale", "it changed since the preview"]]);
  assert.deepEqual(readFileSync(cfg.state), previous);
  assert.equal(loadState(cfg).closed, undefined);
});
