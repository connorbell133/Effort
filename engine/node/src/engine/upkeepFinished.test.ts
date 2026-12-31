import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-finished-retire-")));
process.env.REX_EFFORT_HOME = join(root, "config");
process.env.REX_EFFORT_STATE = join(root, "state");
const { defaults, loadState, updateState, workLockPath, acquireLock, advanceWork } = await import("./core.ts");
const { engineCapabilities, validateEngineRequest } = await import("../shared/engineProtocol.ts");
const { linearCredential } = await import("../node/linearCredential.ts");
const { previewUpkeep, applyUpkeep } = await import("./upkeepOperation.ts");
const { sweep } = await import("./upkeep.ts");
const { UpkeepPlan } = await import("./upkeepPlan.ts");
const guarded = { effort: "Fixture", action: "retire" as const, block: "block:target", exactBlock: true, finishedOnly: true as const };
const receipt = [{ id: "a".repeat(64), fingerprint: "b".repeat(64) }];
test.after(() => rmSync(root, { recursive: true, force: true }));

function request(op: string, params: object) {
  return { version: 1, id: 1, op, params };
}

test("the owner advertises and accepts only exact reviewed Finished retirement", () => {
  assert.equal((engineCapabilities as Record<string, unknown>).upkeepFinishedOnly, true);
  assert.deepEqual(validateEngineRequest(request("upkeep.preview", guarded)).params, guarded);
  const review = { ...guarded, expected: receipt };
  assert.deepEqual(validateEngineRequest(request("upkeep.apply", review)).params, review);
  for (const params of [
    { ...guarded, finishedOnly: false }, { ...guarded, action: "sweep" }, { ...guarded, exactBlock: false },
    { ...guarded, block: "target" }, { ...guarded, block: undefined }, { ...guarded, skip: ["other"] },
  ]) assert.throws(() => validateEngineRequest(request("upkeep.preview", params)), /Invalid engine operation parameters/);
  for (const expected of [undefined, [], [...receipt, { id: "c".repeat(64), fingerprint: "d".repeat(64) }]]) {
    assert.throws(() => validateEngineRequest(request("upkeep.apply", { ...guarded, expected })), /Invalid engine operation parameters/);
  }
});

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(root, "scenario-")), bin = join(dir, "bin"), blocks = join(dir, "blocks.json");
  const logs = join(dir, "calls.jsonl"), prs = join(dir, "prs.json"), flip = join(dir, "capture-change.json");
  const prFlip = join(dir, "capture-pr-change.json");
  mkdirSync(bin);
  const oldPath = process.env.PATH;
  process.env.PATH = bin + ":/usr/bin:/bin";
  t.after(() => { process.env.PATH = oldPath; });
  t.mock.method(linearCredential, "read", async () => undefined);
  const state = join(dir, "state", "state.json");
  const cfg = { ...defaults, name: "Fixture", session: "Fixture", state, archive: join(dir, "archive"),
    _path: join(dir, "fixture.json"), repos: ["fixture/repo"], orchestrator: "lead", pr_poll_seconds: defaults.pr_poll_seconds };
  const worker = (id: string, name = "DEV-77", status = "done", pid = 12) => ({
    block: { block_id: id, creator_name: "com.superlogical.terminal", label: "Workers/" + name, placement: "detached" },
    status: { records: [{ app: "claude", state: status, updated_at: "2026-12-16T05:00:00Z" }] },
    process: { foreground: { cwd: dir, name: "claude", pid } },
  });
  const target = worker("block:target");
  const namesake = worker("block:namesake", "DEV-77", "done", 13);
  const setBlocks = (rows: unknown[]) => writeFileSync(blocks, JSON.stringify(rows));
  setBlocks([target, namesake]);
  writeFileSync(prs, "[]");
  writeFileSync(join(bin, "rex"), `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
const blocks = ${JSON.stringify(blocks)}, logs = ${JSON.stringify(logs)}, flip = ${JSON.stringify(flip)};
const prs = ${JSON.stringify(prs)}, prFlip = ${JSON.stringify(prFlip)};
const read = () => JSON.parse(fs.readFileSync(blocks,"utf8"));
const write = value => fs.writeFileSync(blocks,JSON.stringify(value));
fs.appendFileSync(logs,JSON.stringify(args)+"\\n");
if (args[0] === "session" && args[1] === "list") console.log(JSON.stringify({sessions:[{session_id:"session:fixture",label:"Fixture"}]}));
else if (args[0] === "do") console.log(JSON.stringify({blocks:read(),view:{windows:[]}}));
else if (args[0] === "capture") {
  if (fs.existsSync(flip)) { write(JSON.parse(fs.readFileSync(flip,"utf8"))); fs.unlinkSync(flip); }
  if (fs.existsSync(prFlip)) { fs.writeFileSync(prs, fs.readFileSync(prFlip)); fs.unlinkSync(prFlip); }
  console.log("fixture screen");
}
else if (args[0] === "block" && args[1] === "close") write(read().filter(row => row.block.block_id !== args.at(-1)));
else { console.error("unexpected Rex fixture operation"); process.exit(1); }
`, { mode: 0o700 });
  writeFileSync(join(bin, "gh"), `#!${process.execPath}
const fs=require("node:fs"), args=process.argv.slice(2), query = args.find(arg=>arg.startsWith("query="));
const data=JSON.parse(fs.readFileSync(${JSON.stringify(prs)},"utf8"));
if (data === "unavailable") process.exit(1);
if (query?.includes("query($b:")) console.log(JSON.stringify({data:{b:[],c:[]}}));
else if (query) console.log(JSON.stringify([{data:{search:{nodes:query.includes("reviewDecision")?data.filter(n=>n.state==="OPEN"):data}}}]));
else process.exit(1);
`, { mode: 0o700 });
  const setPRs = (value: unknown) => writeFileSync(prs, JSON.stringify(value));
  const openPR = { id: "P1", number: 1, url: "https://github.com/fixture/repo/pull/1", title: "DEV-77 review", headRefName: "topic",
    state: "OPEN", isDraft: true, closedAt: null, updatedAt: "2026-12-16T05:00:00Z", headRefOid: "a".repeat(40), repository: { nameWithOwner: "fixture/repo" } };
  const closes = () => readFileSync(logs, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(args => args[0] === "block" && args[1] === "close");
  const preview = () => previewUpkeep(cfg, guarded);
  const apply = (selection: typeof receipt) => applyUpkeep(cfg, guarded, selection.map(({ id, fingerprint }) => ({ id, fingerprint })));
  return { cfg, target, namesake, worker, setBlocks, setPRs, openPR, closes, preview, apply,
    flip: (rows: unknown[]) => writeFileSync(flip, JSON.stringify(rows)),
    flipPR: (rows: unknown[]) => writeFileSync(prFlip, JSON.stringify(rows)) };
}

test("Finished requires its own preview and retires exactly the confirmed block, despite duplicate names", async t => {
  const f = fixture(t);
  const preview = await f.preview();
  assert.equal(preview.resources.length, 1);
  await assert.rejects(applyUpkeep(f.cfg, guarded), /preview/);
  const explicit = { effort: guarded.effort, action: guarded.action, block: guarded.block, exactBlock: true };
  const other = await previewUpkeep(f.cfg, explicit);
  const unguarded = await f.apply(other.resources);
  assert.equal(unguarded.resources.some(row => row.status === "applied"), false);
  assert.deepEqual(f.closes(), []);
  const result = await f.apply(preview.resources);
  assert.deepEqual(result.resources.map(row => row.status), ["applied"]);
  assert.deepEqual(f.closes().map(args => args.at(-1)), [guarded.block]);
  assert.ok(loadState(f.cfg).archived[guarded.block]);
  assert.equal(loadState(f.cfg).archived["block:namesake"], undefined);
});

for (const change of ["working", "identity", "new-pr", "unavailable-pr", "during-capture", "pr-during-capture", "work-round", "replaced"] as const) {
  test(`Finished refuses ${change} after approval`, async t => {
    const f = fixture(t);
    const preview = await f.preview();
    assert.equal(preview.resources.length, 1);
    if (change === "working") f.setBlocks([f.worker(guarded.block, "DEV-77", "working"), f.namesake]);
    if (change === "identity") f.setBlocks([f.worker(guarded.block, "DEV-77", "done", 99), f.namesake]);
    if (change === "new-pr") f.setPRs([f.openPR]);
    if (change === "unavailable-pr") f.setPRs("unavailable");
    if (change === "during-capture") f.flip([f.worker(guarded.block, "DEV-77", "working"), f.namesake]);
    if (change === "pr-during-capture") f.flipPR([f.openPR]);
    if (change === "work-round") updateState(f.cfg, st => { advanceWork(st, guarded.block, "2026-12-16T06:00:00Z"); });
    if (change === "replaced") updateState(f.cfg, st => { st.predecessors["block:new"] = guarded.block; });
    const result = await f.apply(preview.resources);
    assert.equal(result.resources.some(row => row.status === "applied"), false);
    assert.deepEqual(f.closes(), []);
    assert.equal(loadState(f.cfg).archived[guarded.block], undefined);
  });
}

test("Finished refuses an active block or a block with an open PR; explicit Stop remains available", async t => {
  const f = fixture(t);
  f.setBlocks([f.worker(guarded.block, "DEV-77", "working"), f.namesake]);
  assert.equal((await f.preview()).resources.length, 0);
  f.setBlocks([f.target, f.namesake]);
  f.setPRs([f.openPR]);
  assert.equal((await f.preview()).resources.length, 0);
  // In particular, the same ticket/name cannot make a second candidate look safe when the PR association is ambiguous.
  const second = { ...guarded, block: "block:namesake" };
  assert.equal((await previewUpkeep(f.cfg, second)).resources.length, 0);
  const explicit = { effort: guarded.effort, action: guarded.action, block: guarded.block, exactBlock: true };
  f.setBlocks([f.worker(guarded.block, "DEV-77", "working"), f.namesake]);
  const preview = await previewUpkeep(f.cfg, explicit);
  assert.equal(preview.resources.length, 1);
  const result = await applyUpkeep(f.cfg, explicit, preview.resources);
  assert.deepEqual(result.resources.map(row => row.status), ["applied"]);
  assert.deepEqual(f.closes().map(args => args.at(-1)), [guarded.block]);
});

test("Finished can retire an Accepted worker with its retained open PR and preserves its archive", async t => {
  const f = fixture(t);
  f.setPRs([f.openPR]);
  updateState(f.cfg, st => { st.verdicts[guarded.block] = { verdict: "accepted", round: 0 }; });
  const preview = await f.preview();
  assert.equal(preview.resources.length, 1);
  const result = await f.apply(preview.resources);
  assert.deepEqual(result.resources.map(row => row.status), ["applied"]);
  assert.deepEqual(f.closes().map(args => args.at(-1)), [guarded.block]);
  assert.equal(loadState(f.cfg).archived[guarded.block].prs[0].url, f.openPR.url);
});

test("Finished refuses a newly attached PR even when an acceptance still stands", async t => {
  const f = fixture(t);
  f.setPRs([f.openPR]);
  updateState(f.cfg, st => { st.verdicts[guarded.block] = { verdict: "accepted", round: 0 }; });
  const preview = await f.preview();
  assert.equal(preview.resources.length, 1);
  f.setPRs([f.openPR, { ...f.openPR, id: "P2", number: 2, url: f.openPR.url.replace(/1$/, "2") }]);
  const result = await f.apply(preview.resources);
  assert.equal(result.resources.some(row => row.status === "applied"), false);
  assert.deepEqual(f.closes(), []);
});

test("Finished works for an exact agent in an unconfigured plain Rex session", async t => {
  const f = fixture(t), plain = { ...f.cfg, _path: undefined, repos: [] };
  const preview = await previewUpkeep(plain, guarded);
  assert.equal(preview.resources.length, 1);
  const confirmed = preview.resources.map(({ id, fingerprint }) => ({ id, fingerprint }));
  const result = await applyUpkeep(plain, guarded, confirmed);
  assert.deepEqual(result.resources.map(row => row.status), ["applied"]);
  assert.deepEqual(f.closes().map(args => args.at(-1)), [guarded.block]);
});

test("Finished follows a durable current DONE when the Rex state is blank and its Inbox item is gone", async t => {
  const f = fixture(t);
  f.setBlocks([f.worker(guarded.block, "DEV-77", "")]);
  const at = "2026-12-16T05:00:00Z";
  updateState(f.cfg, st => { advanceWork(st, guarded.block, at, "Completed this round"); });
  assert.equal((await f.preview()).resources.length, 1, "durable DONE survives an absent action log and inbox");
  updateState(f.cfg, st => { advanceWork(st, guarded.block, "2026-12-16T06:00:00Z"); });
  assert.equal((await f.preview()).resources.length, 0, "new work makes its old report historical");
  assert.deepEqual(f.closes(), []);
});

test("Sweep retains live workers and cleans only gone records when GitHub is unavailable", async t => {
  const f = fixture(t);
  f.cfg.pr_poll_seconds = 0;
  const gone = "block:gone";
  updateState(f.cfg, st => {
    st.spawned[gone] = { name: "Gone", dir: "/nonexistent-effort-fixture" };
  });
  f.setPRs("unavailable");
  const request = { effort: "Fixture", action: "sweep" as const };
  const preview = await previewUpkeep(f.cfg, request);
  assert.ok(preview.lines.some(line => line.includes("GitHub PR status could not be verified")));
  assert.ok(preview.lines.some(line => line.includes("would forget 1 finished burst: Gone")));
  assert.deepEqual(preview.resources.map(row => row.label), ["Gone"]);
  assert.ok(loadState(f.cfg).spawned[gone], "preview preserves the saved record");
  const result = await applyUpkeep(f.cfg, request, preview.resources.map(({ id, fingerprint }) => ({ id, fingerprint })));
  assert.ok(result.lines.some(line => line.includes("GitHub PR status could not be verified")));
  assert.deepEqual(result.resources.filter(row => row.status === "applied").map(row => row.label), ["Gone"]);
  assert.deepEqual(f.closes(), []);
  assert.equal(loadState(f.cfg).spawned[gone], undefined);
  assert.ok(loadState(f.cfg).archived[gone], "cleanup preserves the archived record");
});

test("a later per-repository GitHub failure does not block independent Sweep records", async t => {
  const f = fixture(t);
  f.cfg.pr_poll_seconds = 0;
  const protocol = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = "file";
  t.after(() => { if (protocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL; else process.env.GIT_ALLOW_PROTOCOL = protocol; });
  const checkout = join(dirname(f.cfg._path), "checkout");
  const worktree = join(dirname(checkout), "worktree");
  execFileSync("git", ["init", "-q", "-b", "main", checkout]);
  execFileSync("git", ["-C", checkout, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "one"]);
  execFileSync("git", ["-C", checkout, "remote", "add", "origin", "https://github.com/fixture/sweep-expired.git"]);
  execFileSync("git", ["-C", checkout, "update-ref", "refs/remotes/origin/main", "HEAD"]);
  execFileSync("git", ["-C", checkout, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  execFileSync("git", ["-C", checkout, "branch", "-q", "--set-upstream-to=origin/main", "main"]);
  execFileSync("git", ["-C", checkout, "worktree", "add", "-q", "-b", "topic", worktree]);
  const tip = execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const gone = "block:gone";
  updateState(f.cfg, st => { st.spawned[gone] = { name: "Gone", dir: checkout }; });
  f.setPRs("unavailable");
  const d = { sid: "session:fixture", blocks: [], retire: [], workSources: { github: "ready" } };
  const plan = new UpkeepPlan("fixture");
  await sweep(f.cfg, d, plan);
  assert.ok(plan.preview.lines.some(line => line.includes("kept " + worktree + ": GitHub PR status could not be verified")));
  assert.ok(plan.preview.lines.includes("would update " + checkout + " (main)"));
  assert.deepEqual(plan.preview.resources.map(row => row.label), [checkout, checkout, "Gone"]);
  assert.ok(loadState(f.cfg).spawned[gone]);

  // A successful per-repo read proves removal eligibility, but an expired cache fallback does not.
  f.cfg.pr_poll_seconds = 1;
  f.setPRs([{ ...f.openPR, state: "MERGED", isDraft: false, headRefOid: tip, repository: { nameWithOwner: "fixture/sweep-expired" } }]);
  const available = new UpkeepPlan("fixture");
  await sweep(f.cfg, d, available);
  assert.ok(available.preview.resources.some(row => row.label === worktree));
  const cacheDir = join(root, "state", ".pr-cache");
  let expired = 0;
  for (const file of readdirSync(cacheDir)) {
    const path = join(cacheDir, file), entry = JSON.parse(readFileSync(path, "utf8"));
    if (!entry.q.includes("repo:fixture/sweep-expired")) continue;
    writeFileSync(path, JSON.stringify({ ...entry, at: 0 }));
    expired++;
  }
  assert.ok(expired > 0);
  f.setPRs("unavailable");
  const stale = new UpkeepPlan("fixture");
  await sweep(f.cfg, d, stale);
  assert.deepEqual(stale.preview.resources.map(row => row.label), [checkout, checkout, "Gone"]);
  assert.ok(stale.preview.lines.some(line => line.includes("kept " + worktree + ": GitHub PR status could not be verified")));

  const confirmed = new UpkeepPlan("fixture", available.preview.resources);
  await sweep(f.cfg, d, confirmed);
  const result = confirmed.finish();
  assert.ok(result.resources.some(row => row.label === worktree && row.status === "stale"));
  assert.ok(result.resources.some(row => row.label === checkout && row.status === "failed" && row.reason?.includes("fetch did not finish")));
  assert.deepEqual(result.resources.filter(row => row.status === "applied").map(row => row.label), ["Gone"]);
  assert.ok(existsSync(worktree));
  assert.equal(execFileSync("git", ["-C", checkout, "rev-parse", "refs/heads/topic"], { encoding: "utf8" }).trim(), tip);
  assert.equal(execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), tip);
});

test("Sweep can offer an independent main checkout update without a PR lookup", async t => {
  const f = fixture(t);
  const checkout = join(dirname(f.cfg._path), "checkout");
  execFileSync("git", ["init", "-qb", "main", checkout]);
  execFileSync("git", ["-C", checkout, "remote", "add", "origin", "https://github.com/fixture/repo.git"]);
  f.setPRs("unavailable");
  const d = { sid: "session:fixture", blocks: [{ id: "block:lead", cwd: checkout }], retire: [], workSources: { github: "unavailable" } };
  const plan = new UpkeepPlan("fixture");
  await sweep(f.cfg, d, plan);
  assert.equal(plan.preview.lines.some(line => line.includes("GitHub PR status could not be verified")), false);
  assert.deepEqual(plan.preview.resources.map(row => row.label), [checkout]);
});

test("Sweep accepts a supplied retirement snapshot but keeps a worker with stale PR evidence", async t => {
  const f = fixture(t);
  const worker = { id: "block:target", name: "DEV-77", role: "agent", state: "idle", cwd: "" };
  const d = { sid: "session:fixture", blocks: [worker], retire: [worker] };
  const supplied = new UpkeepPlan("fixture");
  await sweep(f.cfg, d, supplied);
  assert.deepEqual(supplied.preview.resources.map(row => row.label), [worker.name]);
  const stale = new UpkeepPlan("fixture");
  await sweep(f.cfg, { ...d, workSources: { github: "stale" } }, stale);
  assert.deepEqual(stale.preview.resources, []);
  assert.ok(stale.preview.lines.some(line => line.includes("GitHub PR status could not be verified")));
});

test("Finished never closes while another owner operation holds its exact work lock", async t => {
  const f = fixture(t), preview = await f.preview();
  const release = await acquireLock(workLockPath(f.cfg, guarded.block), true);
  assert.ok(release);
  try {
    const result = await f.apply(preview.resources);
    assert.equal(result.resources.some(row => row.status === "applied"), false);
    assert.deepEqual(f.closes(), []);
  } finally { release(); }
});
