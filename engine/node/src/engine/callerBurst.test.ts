import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  callerBurstCheckInput, callerBurstCreateInput, callerBurstResolveInput, callerBurstSelection, requireFreshBurstCaller,
} from "./callerBurst.ts";

const local = { local: true };

test("caller burst permissions come from the host", () => {
  const caller = { cwd: "/project", block: "block:peer" };
  const resolve = { caller, intent: "create" as const, local: true };
  const check = { caller, effort: "Fixture", mode: "effort" as const, options: { dir: "./repo", approved: true } };
  const create = { ...check, requestId: "fixture-id", task: "Inspect", by: "claimed actor" };
  const denied = { local: false };
  for (const run of [
    () => callerBurstResolveInput(resolve, denied),
    () => callerBurstCheckInput(check, denied),
    () => callerBurstCreateInput(create, denied),
  ]) assert.throws(run, { code: "invalid_request", message: /trusted local access/ });
  assert.deepEqual(callerBurstCheckInput(check, local).options, { dir: "./repo" });
  assert.equal(callerBurstCreateInput(create, local).by, undefined);
  const authorized = callerBurstCreateInput(create, { local: true, checkoutApproved: true, actor: "host actor" });
  assert.equal(JSON.stringify(authorized.options), '{"dir":"./repo","approved":true}');
  assert.equal(authorized.by, "host actor");
});

test("a caller-aware peer and the CLI select the same resources and recover through one burst journal", async t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-caller-burst-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixtureEnv = {
    HOME: dir, PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    REX_EFFORT_HOME: dir, REX_EFFORT_STATE: join(dir, "host"), EFFORT_BURST_FIXTURE: dir,
    REX_BLOCK: "block:other-client", REX_SESSION: "session:other",
  };
  // Node's subprocess lookup and inherited variables use the real environment.
  const previousEnv = { ...process.env };
  Object.assign(process.env, fixtureEnv);
  t.after(() => {
    for (const key of Object.keys(fixtureEnv)) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });
  mkdirSync(join(dir, "efforts"));
  mkdirSync(join(dir, "host"));
  const checkout = join(dir, "repo");
  execFileSync("git", ["init", "-qb", "main", checkout]);
  execFileSync("git", ["-C", checkout, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture"]);
  const statePath = join(dir, "effort-state.json");
  const block = "block:caller";
  const session = "session:fixture";
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({
    session: "Baseline", state: statePath, burst: { profiles: { fixture: { agent: "codex" } } },
  }));
  writeFileSync(join(dir, "burst.json"), JSON.stringify({ standing: { session: "Fixture Standing" } }));
  writeFileSync(join(dir, "rex.json"), JSON.stringify({ sid: session, ids: {} }));
  writeFileSync(join(dir, "blocks.json"), JSON.stringify({
    [block]: {
      block: { block_id: block, label: "Previous", creator_name: "com.superlogical.terminal" },
      status: { records: [{ app: "codex", state: "working" }] },
      process: { foreground: { cwd: checkout, name: "fixture-harness" } },
    },
  }));
  const rex = readFileSync(new URL("../../scripts/fixtures/smoke-rex.cjs", import.meta.url), "utf8");
  writeFileSync(join(dir, "rex"), "#!" + process.execPath + "\n" + rex, { mode: 0o700 });

  const { loadBurstScope, selectBurstScope } = await import("./burstCliScope.ts");
  const { burstCheck } = await import("./burstCheck.ts");
  const { burstFingerprint, lookupBurstOperation, submitBurst } = await import("./burstReceipts.ts");
  const resolve = (request: Parameters<typeof callerBurstResolveInput>[0]) =>
    callerBurstSelection(selectBurstScope(callerBurstResolveInput(request, local)), request.caller.cwd);

  assert.deepEqual(resolve({ caller: { cwd: dir }, intent: "check" }),
    { effort: "global", mode: "global", caller: { cwd: dir } });
  assert.deepEqual(resolve({ caller: { cwd: dir }, intent: "create" }),
    { effort: "Fixture Standing", mode: "standing", caller: { cwd: dir } });
  assert.equal(existsSync(join(dir, "efforts", "Fixture Standing.json")), false, "resolve is read-only");

  const cliScope = selectBurstScope({ session, block, check: true });
  const scope = resolve({ caller: { cwd: dir, block, session }, intent: "check" });
  assert.deepEqual(scope, { effort: "Fixture", mode: "effort", caller: { cwd: dir, block } });
  const options = { dir: "repo", profile: "fixture" };
  const cliCheck = { ...cliScope, cwd: dir, options: { profile: "fixture", dir: "repo" } };
  const peerCheck = callerBurstCheckInput({ ...scope, options }, local);
  assert.deepEqual(peerCheck, cliCheck);
  await requireFreshBurstCaller(peerCheck, () => loadBurstScope(peerCheck));
  await assert.rejects(requireFreshBurstCaller({ ...peerCheck, block: "block:foreign" }, () => loadBurstScope(peerCheck)),
    { code: "invalid_request", message: /no longer in the selected burst session/ });
  await assert.rejects(requireFreshBurstCaller({ mode: "standing", block }, () => assert.fail("do not initialize standing here")),
    { code: "invalid_request" });
  const runCheck = (input: typeof cliCheck) =>
    burstCheck(loadBurstScope(input), input.options, undefined, { block: input.block ?? "", cwd: input.cwd });
  const preview = await runCheck(peerCheck);
  assert.deepEqual(preview, await runCheck(cliCheck));
  assert.equal(preview.checkout, checkout);
  assert.equal(preview.agent, "codex");

  const brief = { source: "stdin" as const, text: "# Brief\r\n\r\nOriginal bytes 🐍\n" };
  const request = { requestId: "shared-id", task: "Run checks", brief };
  const queuedOptions = { after: "Previous", name: "Queued", profile: "fixture" };
  const peerCreate = callerBurstCreateInput({ ...scope, options: queuedOptions, ...request }, local);
  const cliCreate = { ...cliScope, cwd: dir, options: { profile: "fixture", name: "Queued", after: "Previous" }, ...request };
  const repeatedPeer = callerBurstCreateInput({
    ...scope, options: { name: "Queued", profile: "fixture", after: "Previous" }, ...request,
    brief: { text: brief.text, source: brief.source },
  }, local);
  assert.equal(burstFingerprint(peerCreate), burstFingerprint(repeatedPeer));
  assert.equal(burstFingerprint(peerCreate), burstFingerprint(cliCreate));
  await requireFreshBurstCaller(peerCreate, () => loadBurstScope(peerCreate));
  const receipt = await submitBurst(cliCreate, undefined, async () => []);
  assert.equal(receipt.phase, "queued");
  assert.equal(receipt.requestId, request.requestId);
  assert.equal(receipt.effort, "Fixture");
  assert.deepEqual(await submitBurst(peerCreate), receipt);
  assert.deepEqual(await submitBurst(repeatedPeer), receipt);
  assert.deepEqual(await submitBurst(cliCreate), receipt);
  assert.deepEqual((await lookupBurstOperation("Fixture", receipt.requestId))?.result, receipt);
  await assert.rejects(submitBurst({ ...peerCreate, brief: { ...brief, text: brief.text.trimEnd() } }),
    { code: "invalid_request", message: /different burst settings/ });
  const fileBrief = { source: "file" as const, text: "# Inline file\r\n\r\nRelative names stay in the text.\n" };
  const fileCreate = callerBurstCreateInput({
    ...scope, options: { ...queuedOptions, name: "File" }, requestId: "file-id", task: "", brief: fileBrief,
  }, local);
  await requireFreshBurstCaller(fileCreate, () => loadBurstScope(fileCreate));
  assert.equal((await submitBurst(fileCreate, undefined, async () => [])).phase, "queued");

  // Fresh operations refuse the closed block. The existing receipt remains readable and repeatable.
  writeFileSync(join(dir, "blocks.json"), "{}");
  await assert.rejects(requireFreshBurstCaller(peerCreate, () => loadBurstScope(peerCreate)), { code: "invalid_request" });
  assert.deepEqual(await submitBurst(repeatedPeer), receipt);
  assert.deepEqual((await lookupBurstOperation("Fixture", receipt.requestId))?.result, receipt);
  const persisted = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(persisted.queue.length, 2);
  assert.equal(persisted.queue[0].by, block);
  assert.deepEqual(readFileSync(persisted.queue[0].args.brief), Buffer.from(brief.text));
  assert.deepEqual(readFileSync(persisted.queue[1].args.brief), Buffer.from(fileBrief.text));
});
