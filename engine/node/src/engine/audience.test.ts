import "./fixtures/scratchHome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audience, audienceData, withAudience, worded } from "./audience.ts";
import { starter } from "./burst.ts";
import { planCheckout } from "./checkoutPolicy.ts";
import { context, makeFork, mergeBack } from "./forks.ts";
import { runWorkflowInWorker } from "./workflowWorker.ts";
import { engineCapabilities, validateEngineRequest } from "../shared/engineProtocol.ts";

delete process.env.REX_BLOCK;
/** What only a terminal user can act on: a flag, or a rex-effort command. */
const CLI = /(^|\s)--[a-z]|\brex-effort [a-z]/;

test("a request's audience holds for its own work only, and the CLI is the default", async () => {
  assert.equal(audience(), "cli");
  assert.deepEqual(audienceData(), {});
  const words = { cli: "pass --interrupt", app: "wait for its turn" };
  await withAudience("app", async () => {
    await Promise.resolve();
    assert.equal(audience(), "app");
    assert.equal(worded(words), "wait for its turn");
    assert.deepEqual(audienceData(), { audience: "app" });
  });
  assert.equal(worded(words), "pass --interrupt");
  assert.equal(withAudience(undefined, () => audience()), "cli");
});

test("owners advertise the app audience and accept only that value in the envelope", () => {
  assert.deepEqual(engineCapabilities.audiences, ["app"]);
  const request = { version: 1, id: 1, op: "board", params: { effort: "Fixture" } };
  assert.equal(validateEngineRequest({ ...request, audience: "app" }).audience, "app");
  assert.equal(validateEngineRequest(request).audience, undefined);
  for (const audience of ["cli", "", null, 1])
    assert.throws(() => validateEngineRequest({ ...request, audience }), /Expected an engine request/);
});

test("a workflow worker runs with the audience of the request that started it", async () => {
  const entry = new URL("./configReads.ts", import.meta.url);
  const workerEntry = new URL("data:text/javascript," + encodeURIComponent(`
    import { parentPort, workerData } from "node:worker_threads";
    parentPort.postMessage({ result: { audience: workerData.audience ?? null } });
  `));
  assert.deepEqual(await withAudience("app", () => runWorkflowInWorker(entry, "poll", {}, { workerEntry })), { audience: "app" });
  assert.deepEqual(await runWorkflowInWorker(entry, "poll", {}, { workerEntry }), { audience: null });
});

test("the app's Checkout policy refusals name the app's choices, never a flag or command", () => {
  for (const [key, text] of Object.entries(starter.texts.checkout_reasons_app as Record<string, string>))
    assert.doesNotMatch(text, CLI, key);
  assert.doesNotMatch(starter.texts.checkout_refused_app, CLI);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "audience-")));
  try {
    const repo = join(tmp, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"]);
    const plan = () => planCheckout({
      c: starter, p: {}, a: { dir: repo }, src: repo, useDir: true, blocks: [], spawned: {}, name: "B", worktrees: join(tmp, "wt"), fetch: false,
    }).refused!;
    assert.match(plan(), CLI, "the CLI keeps its flags");
    const app = withAudience("app", plan);
    assert.match(app, /is protected/);
    assert.match(app, /Choose Automatic or New worktree/);
    assert.doesNotMatch(app, CLI);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("fork and merge-back refusals the app can reach tell the app user what to do there", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "audience-forks-")));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  try {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "first");
    mkdirSync(join(dir, "state"));
    const cfg = { _path: join(dir, "e.json"), state: join(dir, "state", "state.json"), session: "", name: "t" };
    const ctx = () => context(cfg, { ...starter, worktrees: join(dir, "wt") }, []);
    const app = <T>(work: () => Promise<T>) => withAudience("app", work);
    const refusal = async (work: () => Promise<unknown>) => {
      try { await work(); } catch (error) { return (error as Error).message; }
      throw Error("expected a refusal");
    };

    git(repo, "branch", "taken");
    assert.match(await refusal(async () => makeFork(cfg, { name: "taken", from: repo }, await ctx())), /give --branch/);
    const taken = await app(() => refusal(async () => makeFork(cfg, { name: "taken", from: repo }, await ctx())));
    assert.match(taken, /A branch named taken already exists\. Fork again with another name/);
    assert.doesNotMatch(taken, CLI);

    writeFileSync(join(repo, "a.txt"), "edited\n");
    assert.match(await refusal(async () => makeFork(cfg, { name: "b", from: repo }, await ctx())), /--from-last-commit/);
    const dirty = await app(() => refusal(async () => makeFork(cfg, { name: "b", from: repo }, await ctx())));
    assert.match(dirty, /has 1 uncommitted file \(a\.txt\)/);
    assert.match(dirty, /Commit them in that checkout, then fork again/);
    assert.doesNotMatch(dirty, CLI);
    git(repo, "checkout", "--", "a.txt");

    const fork = await makeFork(cfg, { name: "c", from: repo }, await ctx());
    writeFileSync(join(fork.path, "a.txt"), "fork\n");
    assert.match(await refusal(async () => mergeBack(cfg, "c", {}, await ctx())), /rex-effort checkpoint/);
    const unsaved = await app(() => refusal(async () => mergeBack(cfg, "c", {}, await ctx())));
    assert.match(unsaved, /c has uncommitted changes \(a\.txt\)\. Ask its writer to checkpoint them, then merge back again/);
    assert.doesNotMatch(unsaved, CLI);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
