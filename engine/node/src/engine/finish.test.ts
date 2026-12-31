import "./fixtures/scratchHome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { advanceWork, defaults, loadState, record, updateState } from "./core.ts";
import { starter } from "./burst.ts";
import { proofOf } from "./gitinfo.ts";
import { checksReport, doneDefault, openBurstPr, openPr, postProof, proofComment } from "./finish.ts";
import { callerExecutionContext } from "./callerExecution.ts";
import { runCallerFinishOperation, runFinishOperation } from "./finishOperations.ts";
import { finishTexts, signal } from "./localCommands.ts";
import { finishChecks, signals, triage, unmet } from "./model.ts";
import { checkoutStart } from "./checkoutStart.ts";
import { dueNudges } from "./acting.ts";
import { putVerdict } from "./verdicts.ts";
import { freezeFinishContract, observeBoardWork, readWorkOutcomeEvidence, rememberWorkLaunch } from "./workOutcomeEvidence.ts";
import { runSignal } from "./signalWorkflow.ts";
import { CONVERSION_WINDOW_MS, workRoundOutcomes } from "../shared/workOutcomes.ts";
import { blockStatus, type StatusBlock } from "../shared/blockStatus.ts";

// A fake gh on PATH (as gitinfo.test.ts does) that keeps one PR in world.json, and a real Git
// checkout whose origin reads as GitHub but pushes to a local bare repository.
const FAKE_GH = `#!${process.execPath}
const fs = require("node:fs"), dir = __dirname, path = dir + "/world.json";
const world = JSON.parse(fs.readFileSync(path, "utf8")), args = process.argv.slice(2);
fs.appendFileSync(dir + "/calls", JSON.stringify(args) + "\\n");
const save = () => fs.writeFileSync(path, JSON.stringify(world));
const node = () => world.pr && { number: 7, url: "https://github.com/owner/r/pull/7", title: world.pr.title, state: world.pr.state, createdAt: world.pr.createdAt || new Date().toISOString(),
  isDraft: !!world.pr.draft, isCrossRepository: !!world.pr.fork, headRefName: world.pr.branch, headRefOid: world.head, baseRefName: world.pr.base,
  commits: { nodes: [{ commit: { statusCheckRollup: world.ci ? { state: world.ci } : null } }] },
  comments: { nodes: world.comments.map((body, i) => ({ body, url: "https://github.com/owner/r/pull/7#c" + i })) } };
if (args[0] === "api" && args[1] === "graphql") {
  const q = args.find((a) => a.startsWith("query="));
  if (world.unavailable || (world.unavailableAfterPush && fs.existsSync(world.unavailableAfterPush))) {
    console.log(JSON.stringify({ data: { repository: null }, errors: [{ message: "repository unavailable" }] }));
    process.exit(0);
  }
  if (q.includes("ref(qualifiedName")) {
    if (world.partialBase) { console.log(JSON.stringify({ data: { repository: {} } })); process.exit(0); }
    const ref = args.find((a) => a.startsWith("ref=")).slice("ref=refs/heads/".length);
    console.log(JSON.stringify({ data: { repository: { ref: (world.branches || ["main"]).includes(ref) ? { name: ref } : null } } }));
    process.exit(0);
  }
  if (world.ciSeq?.length) { world.ci = world.ciSeq.shift(); save(); }
  if (world.pushedRef && fs.existsSync(world.pushedRef)) world.head = fs.readFileSync(world.pushedRef, "utf8").trim();
  const repository = q.includes("pullRequests(") ? { pullRequests: { nodes: world.pr ? [node()] : [] } } : { pullRequest: node() };
  console.log(JSON.stringify({ data: { repository } }));
} else if (args[0] === "pr" && args[1] === "create") {
  if (world.noCreateUrl) process.exit(0);
  const get = (f) => args[args.indexOf(f) + 1];
  world.publisher = process.ppid;
  world.pr = { title: get("--title"), branch: get("--head"), base: args.includes("--base") ? get("--base") : "main", state: "OPEN", draft: args.includes("--draft"), body: get("--body") };
  save();
  if (world.createAckLost) { console.error("connection reset after create"); process.exit(1); }
  console.log("https://github.com/owner/r/pull/7");
} else if (args[0] === "pr" && args[1] === "edit") {
  world.publisher = process.ppid;
  world.pr.title = args[args.indexOf("--title") + 1];
  save();
  if (world.editAckLost) { console.error("connection reset after edit"); process.exit(1); }
} else if (args[0] === "pr" && args[1] === "checks") {
  if (!world.checks.length) { console.error("no checks reported on the 'dev-42' branch"); process.exit(1); }
  console.log(JSON.stringify(world.checks));
  if (world.checks.some((c) => c.bucket === "fail")) process.exit(1);
} else if (args[0] === "run" && args[1] === "view") {
  console.log(Array.from({ length: 40 }, (_, i) => "log line " + i).join("\\n"));
} else if (args[0] === "pr" && args[1] === "comment") {
  if (world.holdProofOn === process.ppid) {
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 8000;
    while (!fs.existsSync(dir + "/release-proof") && Date.now() < deadline) Atomics.wait(wait, 0, 0, 20);
  }
  world.comments.push(fs.readFileSync(0, "utf8"));
  save();
  if (world.proofAckLost) { console.error("connection reset after comment"); process.exit(1); }
} else process.exit(2);
`;

function fixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-finish-")));
  const oldPath = process.env.PATH,
    oldBlock = process.env.REX_BLOCK,
    oldState = process.env.REX_EFFORT_STATE,
    oldCwd = process.cwd();
  t.after(() => {
    process.env.PATH = oldPath;
    if (oldBlock === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = oldBlock;
    if (oldState === undefined) delete process.env.REX_EFFORT_STATE;
    else process.env.REX_EFFORT_STATE = oldState;
    process.chdir(oldCwd);
    rmSync(root, { recursive: true, force: true });
  });
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(bin, "world.json"), JSON.stringify({ pr: null, head: "", ci: "", checks: [], comments: [] }));
  process.env.PATH = bin + ":" + oldPath;
  process.env.REX_BLOCK = "block:me";
  process.env.REX_EFFORT_STATE = root;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const main = join(root, "main"),
    dir = join(root, "wt"),
    bare = join(root, "origin.git");
  git(root, "init", "-q", "--bare", bare);
  git(root, "init", "-q", "-b", "main", main);
  git(main, "commit", "-q", "--allow-empty", "-m", "base");
  git(main, "remote", "add", "origin", "https://github.com/owner/r.git");
  git(main, "config", "remote.origin.pushurl", bare);
  git(main, "worktree", "add", "-q", "-b", "dev-42", dir);
  git(dir, "commit", "-q", "--allow-empty", "-m", "fix");
  const state = join(root, "state.json"),
    report = join(root, "reports", "DEV-42.md");
  const rec = { name: "DEV-42", dir, branch: "dev-42", base: "main", report, task: "fix login", checks: ["pr", "green", "report"] };
  writeFileSync(state, JSON.stringify({ spawned: { "block:me": rec } }));
  const cfg: Record<string, any> = { ...structuredClone(defaults), _path: join(root, "effort.json"), name: "e", session: "S", state };
  const conf = structuredClone(starter);
  const world = () => JSON.parse(readFileSync(join(bin, "world.json"), "utf8"));
  const setWorld = (patch: object) => writeFileSync(join(bin, "world.json"), JSON.stringify({ ...world(), ...patch }));
  const setRec = (patch: object) => writeFileSync(state, JSON.stringify({ spawned: { "block:me": { ...rec, ...patch } } }));
  const calls = () => readFileSync(join(bin, "calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { root, dir, bare, report, cfg, conf, git, world, setWorld, setRec, calls };
}

const typedCaller = { effort: "e", block: "block:me" };
const engineCommand = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
const currentPr = { title: "DEV-42: fix login", branch: "dev-42", base: "main", state: "OPEN" };

test("pr then done keeps a confirmed receipt only for the completed work", async t => {
  for (const activity of ["creation", "update", "send", "reject", "checkpoint"] as const) await t.test(activity, async t => {
    const f = fixture(t);
    const existing = activity === "update";
    const unbroken = activity === "creation" || existing;
    const block = typedCaller.block;
    const initial = f.git(f.dir, "rev-parse", "HEAD~1");
    const checks = ["pr", "green", "report"];
    const context = { ...freezeFinishContract(checks, {}, f.dir, "dev-42"), initialHead: initial };
    const launchedAt = new Date(Date.now() - 1000).toISOString();
    f.setRec({ outcome_id: block, finish_contract: context.finish, at: launchedAt });
    updateState(f.cfg, state => rememberWorkLaunch(state, block, launchedAt, context));
    f.setWorld({
      pr: existing ? currentPr : null, head: initial, ci: "SUCCESS",
      pushedRef: join(f.bare, "refs", "heads", "dev-42"),
    });
    mkdirSync(join(f.root, "reports"));
    writeFileSync(f.report, "# verified work\n");
    const opened = openBurstPr(f.cfg, typedCaller, f.conf);
    assert.equal(opened.status, existing ? "updated" : "created");
    const before = readWorkOutcomeEvidence(f.cfg)[0]!.rounds[0]!.prs![0]!;
    assert.equal(before.action, existing ? "updated" : "created");

    if (activity === "send" || activity === "reject") {
      updateState(f.cfg, state => {
        const at = new Date().toISOString();
        if (activity === "reject") putVerdict(state, block, "rejected", "More work", null, null, at);
        advanceWork(state, block, at);
      });
    } else if (activity === "checkpoint") {
      f.git(f.dir, "commit", "-q", "--allow-empty", "-m", "checkpoint");
      f.git(f.dir, "push", "-q", "origin", "dev-42");
      const newer = f.git(f.dir, "rev-parse", "HEAD");
      observeBoardWork(f.cfg, { work_outcomes: { [block]: true } }, [], [],
        [{ ...currentPr, repo: "owner/r", n: 7, head: newer }], {}, new Date().toISOString());
      assert.equal(readWorkOutcomeEvidence(f.cfg)[0]!.rounds[0]!.prs![0]!.head, newer);
    }

    await runSignal(f.cfg, "signal.done", typedCaller);
    await runSignal(f.cfg, "signal.done", typedCaller);
    const evidence = readWorkOutcomeEvidence(f.cfg);
    const result = workRoundOutcomes(evidence, Date.parse(launchedAt) + CONVERSION_WINDOW_MS);
    const current = result.rounds.find(round => round.current)!;
    assert.equal(current.round, activity === "send" || activity === "reject" ? 2 : 1);
    assert.equal(current.verification, "verified");
    assert.equal(current.association, unbroken ? (existing ? "updated" : "new") : "identified");
    assert.equal(evidence[0]!.rounds.find(round => round.round === current.round)?.prs?.[0]?.source, unbroken ? "receipt" : "exact_head");
    if (unbroken) assert.equal(current.pullRequests[0]?.attributedAt, before.attributedAt);
    assert.equal(result.rounds.flatMap(round => round.pullRequests).length, unbroken ? 1 : 2);
    assert.equal(result.distinctPrs, 1);
    assert.equal(result.conversion24h.converted, 1);
  });
});

test("typed finish calls distinguish missing, pending, created, merged and local-only outcomes", async (t) => {
  const f = fixture(t);
  process.env.REX_BLOCK = "block:wrong";
  const args = { ...typedCaller };
  assert.equal((await runFinishOperation(f.cfg, "pr.checks", args)).status, "checked");
  const missing = await runFinishOperation(f.cfg, "pr.checks", args);
  assert.equal(missing.status === "checked" && missing.availability, "missing");
  const created = await runFinishOperation(f.cfg, "pr.open", args);
  assert.deepEqual(created, { status: "created", branch: "dev-42", pr: { n: 7, url: "https://github.com/owner/r/pull/7" }, uncommitted: 0 });
  f.setWorld({ ci: "PENDING", checks: [{ name: "build", bucket: "pending" }] });
  const pending = await runFinishOperation(f.cfg, "pr.checks", args);
  assert.equal(pending.status === "checked" && pending.pr?.ci, "PENDING");
  assert.equal(pending.status === "checked" && pending.checks[0]?.bucket, "pending");
  assert.equal(pending.status === "checked" && pending.finish.find(check => check.name === "green")?.ok, false);
  const formatted = await runFinishOperation(f.cfg, "pr.checks", { ...args, format: "json" });
  assert.equal(formatted.status, "checked");
  if (formatted.status === "checked") assert.equal(JSON.parse(formatted.display!).pr.ci, "PENDING");
  assert.equal((await runFinishOperation(f.cfg, "pr.open", args)).status, "updated");

  f.setWorld({ pr: { ...currentPr, state: "MERGED" } });
  f.git(f.bare, "update-ref", "-d", "refs/heads/dev-42");
  const merged = await runFinishOperation(f.cfg, "pr.open", args);
  assert.equal(merged.status, "refused");
  assert.equal(merged.pr?.n, 7);
  assert.throws(() => f.git(f.bare, "rev-parse", "--verify", "-q", "refs/heads/dev-42"));

  f.git(f.dir, "remote", "remove", "origin");
  const reads = f.calls().length;
  const local = await runFinishOperation(f.cfg, "pr.checks", args);
  assert.equal(local.status === "checked" && local.availability, "local_only");
  assert.equal((await runFinishOperation(f.cfg, "pr.open", args)).status, "refused");
  assert.equal(f.calls().length, reads);
});

test("GitHub lookup failure cannot be mistaken for a missing PR; an identically named fork is never edited", async (t) => {
  const f = fixture(t);
  f.setWorld({ unavailable: true });
  assert.equal((await runFinishOperation(f.cfg, "pr.open", typedCaller)).status, "unavailable");
  assert.equal((await runFinishOperation(f.cfg, "pr.checks", typedCaller)).status, "unavailable");
  assert.throws(() => f.git(f.bare, "rev-parse", "--verify", "-q", "refs/heads/dev-42"));
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 0);
  f.setWorld({ unavailable: false, pr: { ...currentPr, fork: true } });
  assert.equal((await runFinishOperation(f.cfg, "pr.open", { ...typedCaller, title: "Our own branch" })).status, "created");
  assert.equal(f.calls().filter(([, action]) => action === "edit").length, 0);
});

test("incomplete GitHub responses use the configured finish messages", async (t) => {
  const f = fixture(t);
  Object.assign(f.conf.texts.finish_commands, {
    pr_lookup_unavailable: "NO LOOKUP {repo} {branch}",
    pr_base_unavailable: "NO BASE {repo} {base}",
    pr_create_unconfirmed: "NO CREATED URL {repo} {branch}",
  });
  f.setWorld({ unavailable: true });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /^Error: NO LOOKUP owner\/r dev-42$/);
  await assert.rejects(checksReport(f.cfg, {}, f.conf), /^Error: NO LOOKUP owner\/r dev-42$/);
  f.setWorld({ unavailable: false, partialBase: true });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /^Error: NO BASE owner\/r main$/);
  f.setWorld({ partialBase: false, noCreateUrl: true });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /pushed dev-42.*NO CREATED URL owner\/r dev-42/);
});

test("a timed-out real Git push can leave the branch and a concurrently opened PR; retry reuses them", async (t) => {
  const f = fixture(t);
  const bin = join(f.root, "bin");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const wrapper = join(bin, "git");
  writeFileSync(wrapper, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const result = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
const file = __dirname + "/world.json", world = JSON.parse(fs.readFileSync(file, "utf8"));
if (args[2] === "push" && result.status === 0 && world.prDuringPush) {
  world.pr = world.prDuringPush;
  delete world.prDuringPush;
  fs.writeFileSync(file, JSON.stringify(world));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
}
process.exit(result.status ?? 1);
`);
  chmodSync(wrapper, 0o755);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  f.setWorld({ head, prDuringPush: currentPr });
  const first = openBurstPr(f.cfg, typedCaller, f.conf, 2500);
  assert.equal(first.status, "uncertain");
  assert.match("message" in first ? first.message : "", /The remote may have accepted it/);
  assert.equal("pr" in first && first.pr?.n, 7);
  assert.equal(f.git(f.bare, "rev-parse", "refs/heads/dev-42"), head);
  assert.equal((await runFinishOperation(f.cfg, "pr.open", typedCaller)).status, "updated");
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 0);
});

test("failed PR observation or local status after a confirmed push preserves explicit push evidence", async (t) => {
  const f = fixture(t);
  const pushed = join(f.bare, "refs", "heads", "dev-42");
  f.setWorld({ unavailableAfterPush: pushed, pr: currentPr });
  const result = await runFinishOperation(f.cfg, "pr.open", typedCaller);
  assert.equal(result.status, "uncertain");
  assert.deepEqual("push" in result && result.push, { branch: "dev-42", status: "confirmed" });
  assert.equal(result.pr?.n, 7);
  assert.equal(f.git(f.bare, "rev-parse", "refs/heads/dev-42"), f.git(f.dir, "rev-parse", "HEAD"));

  f.setWorld({ unavailableAfterPush: null });
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  writeFileSync(join(f.root, "bin", "git"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[2] === "status") { console.error("fixture status unavailable"); process.exit(1); }
process.exit(require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" }).status ?? 1);
`, { mode: 0o755 });
  const missingStatus = await runFinishOperation(f.cfg, "pr.open", typedCaller);
  assert.equal(missingStatus.status, "uncertain");
  assert.deepEqual("push" in missingStatus && missingStatus.push, { branch: "dev-42", status: "confirmed" });
  assert.match("message" in missingStatus ? missingStatus.message : "", /pushed dev-42.*fixture status unavailable/);
  assert.equal(missingStatus.pr?.n, 7);
  assert.equal(f.calls().filter(([, action]) => action === "create" || action === "edit").length, 0);
});

test("lost GitHub create, edit and proof acknowledgments reconcile against the recorded PR", async (t) => {
  const f = fixture(t);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  f.setWorld({ head, createAckLost: true, editAckLost: true, proofAckLost: true });
  assert.equal((await runFinishOperation(f.cfg, "pr.open", typedCaller)).status, "reconciled", "creation is visible but acknowledgment was lost");
  assert.equal((await runFinishOperation(f.cfg, "pr.open", { ...typedCaller, title: "Reconciled title" })).status, "updated");
  assert.equal((await runFinishOperation(f.cfg, "pr.open", { ...typedCaller, title: "Reconciled title" })).status, "updated");
  assert.equal(f.world().pr.title, "DEV-42: Reconciled title");
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 1);
  assert.equal(f.calls().filter(([, action]) => action === "edit").length, 1);

  const target = "https://github.com/user-attachments/assets/1234-abcd";
  writeFileSync(join(f.dir, "proof.md"), target);
  const params = { ...typedCaller, cwd: f.dir, target: "proof.md" };
  assert.equal((await runFinishOperation(f.cfg, "proof.post", params)).status, "already_posted");
  assert.equal((await runFinishOperation(f.cfg, "proof.post", params)).status, "already_posted");
  assert.deepEqual(f.world().comments, [proofComment(head, target)]);
  assert.equal(f.calls().filter(([, action]) => action === "comment").length, 1);
});

test("daemon and credential-scoped CLI delivery share exact PR identity and serialize the same proof", { timeout: 20_000 }, async (t) => {
  let stop = async () => {};
  t.after(() => stop());
  const f = fixture(t);
  const bin = join(f.root, "bin");
  mkdirSync(join(f.root, "efforts"));
  writeFileSync(join(f.root, "efforts", "e.json"), JSON.stringify({ session: "S", state: f.cfg.state }));
  writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const env = { HOME: f.root, REX_EFFORT_HOME: f.root, REX_EFFORT_STATE: f.root, PATH: process.env.PATH };
  const hooks = join(f.root, "hooks");
  const pushEnvironment = join(hooks, "push-environment");
  const monitorEnvironment = join(hooks, "monitor-environment");
  mkdirSync(hooks);
  const environmentCheck = (path: string) => `#!/bin/sh
if [ "\${EFFORT_FIXTURE_ENV_ONLY_CANARY+x}" = x ]; then
  echo present >> "${path}"
else
  echo absent >> "${path}"
fi
`;
  writeFileSync(join(hooks, "pre-push"), environmentCheck(pushEnvironment), { mode: 0o700 });
  f.git(f.dir, "config", "core.hooksPath", hooks);
  // The environment each `git status` gets, which every program it starts from the repository's config (an fsmonitor
  // hook, a clean filter) inherits. Recorded at the command: whether `git status` starts such a program depends on
  // the installed Git, and Git 2.43 (Ubuntu 24.04's) starts neither.
  const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh
case " $* " in *" status "*)
  ${environmentCheck(monitorEnvironment).replace("#!/bin/sh\n", "")};;
esac
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o700 });
  const daemon = spawn(process.execPath, [fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url)), "serve", "--daemon"], {
    env: { ...env, EFFORT_FIXTURE_ENV_ONLY_CANARY: "daemon-test-value" }, cwd: f.root, stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(daemon, "exit");
  let stderr = "";
  daemon.stderr?.on("data", chunk => { stderr += chunk; });
  stop = async () => {
    daemon.kill("SIGTERM");
    await exited;
  };
  const socket = join(f.root, "serve.sock");
  for (let i = 0; i < 100 && !existsSync(socket) && daemon.exitCode === null; i++) await delay(30);
  assert.ok(existsSync(socket), stderr);
  const run = ([command, ...args]: string[], local = false) => promisify(execFile)(process.execPath, [engineCommand, command!, "--effort", "e", ...args], {
    env: {
      ...env, REX_BLOCK: "block:me",
      ...(local ? { GH_CONFIG_DIR: join(f.root, "gh"), EFFORT_FIXTURE_ENV_ONLY_CANARY: "cli-test-value" } : {}),
    },
    cwd: f.dir, timeout: 9000,
  });
  const created = await run(["pr"]);
  assert.match(created.stdout, /^pushed dev-42; opened https:\/\/github.com\/owner\/r\/pull\/7\n$/);
  assert.equal(f.world().publisher, daemon.pid, "the daemon received the exact caller block even while Rex was down");
  assert.deepEqual(readFileSync(pushEnvironment, "utf8").trim().split("\n"), ["absent"]);
  const monitorBefore = readFileSync(monitorEnvironment, "utf8").trim().split("\n");
  assert.ok(monitorBefore.length && monitorBefore.every(value => value === "absent"));
  await assert.rejects(run(["checks", "--json"]), error => {
    const { code, stdout } = error as { code?: number; stdout?: string };
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout ?? "{}").pr?.n, 7);
    return true;
  });
  f.git(f.dir, "commit", "-q", "--allow-empty", "-m", "advance branch before standalone push");
  const override = await run(["pr", "--title", "With override"], true);
  assert.match(override.stdout, /^pushed dev-42; #7 updated/);
  assert.notEqual(f.world().publisher, daemon.pid);
  assert.deepEqual(readFileSync(pushEnvironment, "utf8").trim().split("\n"), ["absent", "present"]);
  assert.ok(readFileSync(monitorEnvironment, "utf8").trim().split("\n").slice(monitorBefore.length).includes("present"));
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 1);

  const head = f.git(f.dir, "rev-parse", "HEAD");
  const target = "https://github.com/user-attachments/assets/proof";
  f.setWorld({ head, holdProofOn: daemon.pid });
  const comments = () => f.calls().filter(([, action]) => action === "comment").length;
  const branchLookups = () => f.calls().filter((args: string[]) => args.some(arg => arg.includes("pullRequests("))).length;
  const first = run(["proof", "post", target, "--pr", "0"]);
  for (let i = 0; i < 150 && !comments(); i++) await delay(30);
  assert.equal(comments(), 1, "the daemon inferred the branch for --pr 0 and entered GitHub's comment call");
  const beforeSecond = branchLookups();
  const second = run(["proof", "post", target], true);
  try {
    for (let i = 0; i < 100 && branchLookups() === beforeSecond; i++) await delay(30);
    assert.equal(branchLookups(), beforeSecond + 1, "the local retry looked up the same branch while the daemon was posting");
  } finally {
    writeFileSync(join(bin, "release-proof"), "");
  }
  for (const answer of await Promise.all([first, second])) assert.match(answer.stdout, /proof of .* posted on #7/);
  assert.equal(comments(), 1);
  assert.deepEqual(f.world().comments, [proofComment(head, target)]);
});

test("finish keeps explicit execution context local and does not repeat a lost hosted write", { timeout: 30_000 }, async (t) => {
  let stop = async () => {};
  t.after(() => stop());
  const f = fixture(t);
  const bin = join(f.root, "bin");
  const path = join(f.root, "efforts", "e.json");
  mkdirSync(join(f.root, "efforts"));
  writeFileSync(path, JSON.stringify({ session: "S", state: f.cfg.state }));
  const traces = join(f.root, "trace.jsonl");
  const frames: unknown[] = [];
  const server = createServer(socket => {
    socket.write('{"version":1,"link":"down","engine":"typescript"}\n');
    createInterface({ input: socket }).on("line", line => {
      const frame = JSON.parse(line);
      if (frame.op === "ping") {
        socket.write(JSON.stringify({ id: frame.id, result: { runtime: "typescript",
          protocol: { version: 1, operations: ["pr.open", "proof.post"], traceContext: "w3c" },
        } }) + "\n");
      } else {
        frames.push({ op: frame.op, params: frame.params });
        socket.destroy();
      }
    });
  });
  server.listen(join(f.root, "serve.sock"));
  await once(server, "listening");
  stop = () => new Promise<void>(resolve => server.close(() => resolve()));

  const run = ([command, ...args]: string[], options: { effort?: string; cwd?: string; environment?: NodeJS.ProcessEnv } = {}) =>
    promisify(execFile)(process.execPath, [engineCommand, command!, "--effort", options.effort ?? "e", ...args], {
      env: { HOME: f.root, PATH: process.env.PATH, REX_EFFORT_HOME: f.root, REX_EFFORT_STATE: f.root,
        REX_BLOCK: "block:me", REX_EFFORT_TRACE_FILE: traces, ...options.environment },
      cwd: options.cwd ?? f.dir, timeout: 8000,
    });
  const expectedFrames = [{ op: "pr.open", params: { ...typedCaller, draft: false, force: false, title: "Lost reply" } }];
  await assert.rejects(run(["pr", "--title", "Lost reply"]), /disconnected|exited/i);
  assert.deepEqual(frames, expectedFrames);
  assert.equal(existsSync(join(bin, "calls")), false, "losing a dispatched response must not run a local GitHub command");
  assert.equal(f.git(f.bare, "branch", "--list", "dev-42"), "");

  const hooks = join(f.root, "caller-hooks");
  const hookObserved = join(f.root, "caller-hook-ran");
  const accountObserved = join(bin, "caller-account-used");
  const gitConfig = join(f.root, "caller-git-config");
  const ghConfig = join(f.root, "caller-account-canary");
  mkdirSync(hooks);
  writeFileSync(gitConfig, "[core]\n\thooksPath = " + JSON.stringify(hooks) + "\n");
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\n: > " + JSON.stringify(hookObserved) + "\n", { mode: 0o700 });
  writeFileSync(join(bin, "gh"), FAKE_GH.replace("const save =", () =>
    'if (process.env.GH_CONFIG_DIR === ' + JSON.stringify(ghConfig) + ') fs.writeFileSync(' +
    JSON.stringify(accountObserved) + ', "");\nconst save ='));
  const created = await run(["pr"], { environment: { GIT_CONFIG_GLOBAL: gitConfig, GH_CONFIG_DIR: ghConfig } });
  assert.match(created.stdout, /opened https:\/\/github\.com\/owner\/r\/pull\/7/);
  assert.ok(existsSync(hookObserved), "the local Git subprocess used the caller's global configuration");
  assert.ok(existsSync(accountObserved), "the local GitHub subprocess used the caller's account configuration");
  assert.deepEqual(frames, expectedFrames, "a caller environment cannot dispatch to the daemon");

  const explicit = await run(["pr", "--title", "Explicit file"], { effort: path });
  assert.match(explicit.stdout, /#7 updated/);
  const direct = await run(["pr", "--title", "Direct"], { environment: { REX_EFFORT_DIRECT_ENGINE: "1" } });
  assert.match(direct.stdout, /#7 updated/);

  const nested = join(f.dir, "nested");
  mkdirSync(nested);
  const attachment = "https://github.com/user-attachments/assets/proof-only-canary";
  writeFileSync(join(nested, "proof.md"), attachment);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  f.setWorld({ head });
  const localFile = await run(["proof", "post", "proof.md", "--pr", "7"], { cwd: nested });
  assert.match(localFile.stdout, /posted on #7/);

  const other = join(f.root, "other-checkout");
  f.git(f.dir, "worktree", "add", "--detach", other, head);
  const otherProof = "https://github.com/user-attachments/assets/other-checkout";
  const localCheckout = await run(["proof", "post", otherProof, "--pr", "7"], { cwd: other });
  assert.match(localCheckout.stdout, /posted on #7/);
  assert.deepEqual(f.world().comments, [proofComment(head, attachment), proofComment(head, otherProof)]);

  const beforeBadContext = f.calls();
  await assert.rejects(run(["proof", "post", attachment, "--pr", "7"], { effort: join(f.root, "missing.json") }),
    /explicit effort config path/i);
  await assert.rejects(runCallerFinishOperation(f.cfg, callerExecutionContext(f.cfg), "pr.open", { ...typedCaller, effort: "different" }),
    { code: "invalid_request", afterDispatch: false });
  assert.deepEqual(f.calls(), beforeBadContext, "an impossible caller context must fail before GitHub reads or writes");
  assert.deepEqual(frames, expectedFrames, "explicit file, checkout, proof source and direct choices are never forwarded");
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 1);
  assert.equal(f.calls().filter(([, action]) => action === "edit").length, 2);
  const trace = readFileSync(traces, "utf8");
  assert.match(trace, /effort\.cli\.pr/);
  for (const value of [ghConfig, gitConfig, path, attachment, otherProof]) {
    assert.ok(!trace.includes(value), "execution context and proof payload must not enter the trace");
  }
});

test("pr pushes the burst's own branch and opens its PR on the recorded base, and refuses helpers and the wrong branch", (t) => {
  const f = fixture(t);
  f.setRec({ shared: true });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /helper in a shared checkout/);
  f.setRec({});
  f.git(f.dir, "switch", "-q", "-c", "other");
  assert.throws(() => openPr(f.cfg, {}, f.conf), /on other, not a branch of its own/);
  f.git(f.dir, "switch", "-q", "dev-42");

  const out = openPr(f.cfg, { draft: true }, f.conf);
  assert.match(out, /pushed dev-42; opened https:\/\/github.com\/owner\/r\/pull\/7/);
  assert.equal(f.git(f.bare, "rev-parse", "dev-42"), f.git(f.dir, "rev-parse", "HEAD"));
  const pr = f.world().pr;
  assert.deepEqual([pr.title, pr.base, pr.branch, pr.draft], ["DEV-42: fix login", "main", "dev-42", true]);
  assert.match(pr.body, /fix login\n\nFrom burst DEV-42, onto main\./);

  f.setWorld({ head: f.git(f.dir, "rev-parse", "HEAD") });
  writeFileSync(join(f.dir, "loose.txt"), "x");
  const again = openPr(f.cfg, { title: "Fix the login redirect" }, f.conf);
  assert.match(again, /#7 updated/);
  assert.match(again, /1 uncommitted paths are not in the PR/);
  assert.equal(f.world().pr.title, "DEV-42: Fix the login redirect");
  assert.equal(f.calls().filter((c) => c[1] === "create").length, 1);
});

test("checks shows failing jobs with log tails and what the engine judges left; done without an argument waits for it", async (t) => {
  const f = fixture(t);
  f.setWorld({
    pr: { title: "DEV-42: fix login", branch: "dev-42", base: "main", state: "OPEN" },
    head: f.git(f.dir, "rev-parse", "HEAD"),
    ci: "FAILURE",
    checks: [
      { name: "test", bucket: "fail", workflow: "CI", link: "https://github.com/owner/r/actions/runs/1/job/99" },
      { name: "lint", bucket: "pass", workflow: "CI", link: "https://github.com/owner/r/actions/runs/1/job/98" },
    ],
  });
  f.conf.check_commands = { flag: "test -f flag || { echo no flag here; exit 1; }" };
  f.setRec({ checks: ["pr", "green", "flag", "report"] });
  const r = await checksReport(f.cfg, {}, f.conf, 0);
  assert.equal(r.left, 3);
  assert.match(r.text, /#7 open, checks failure/);
  assert.match(r.text, /fail +CI \/ test/);
  assert.match(r.text, /log line 39/);
  assert.doesNotMatch(r.text, /log line 10\n/);
  assert.match(r.text, /✓ pr/);
  assert.match(r.text, /✗ green: checks are failure on #7/);
  assert.match(r.text, /✗ flag: the `flag` check does not pass: no flag here/);
  assert.match(r.text, /left: checks are failure on #7; the `flag` check does not pass: no flag here; write your report to .*DEV-42\.md$/);
  assert.ok(f.calls().some((c) => c.join(" ") === "run view --job 99 -R owner/r --log-failed"));

  await assert.rejects(doneDefault(f.cfg, f.conf), /not recorded: DEV-42 is not finished \(checks are failure on #7; .*write your report to/);
  assert.equal(existsSync(join(f.root, "actions.jsonl")), false);

  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done\n");
  writeFileSync(join(f.dir, "flag"), "");
  f.setWorld({ ci: "SUCCESS", checks: [{ name: "test", bucket: "pass" }] });
  f.conf.check_commands.flag = "test -f flag"; // runCheck keeps an answer for 30 seconds per command
  const json = JSON.parse((await checksReport(f.cfg, { json: true }, f.conf, 0)).text);
  assert.deepEqual(json.left, []);
  assert.equal(json.pr.ci, "SUCCESS");
  // cli.ts records what doneDefault returns through `signal`, as `done TEXT` does.
  assert.match(signal(f.cfg, "done", await doneDefault(f.cfg, f.conf), f.conf.texts.finish_commands), /^done recorded for DEV-42: /);
  const [action] = readFileSync(join(f.root, "actions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual([action.action, action.name, action.text, action.block], ["done", "DEV-42", f.report, "block:me"]);
  f.setRec({ report: undefined }); // a block no burst briefed: `done` records "finished" as before
  assert.equal(await doneDefault(f.cfg, f.conf), "");
});

test("proof post writes the comment the proof check reads, and refuses unpushed heads and proof without the marker", async (t) => {
  const f = fixture(t);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  f.git(f.dir, "push", "-q", "origin", "dev-42");
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head });
  process.chdir(f.dir);
  const url = "https://github.com/user-attachments/assets/1234-abcd";
  await assert.rejects(postProof(f.cfg, { target: "https://example.com/video.mp4" }, f.conf), /holds `user-attachments\/assets`/);
  writeFileSync(join(f.root, "clip.bin"), Buffer.from([1, 0, 2]));
  await assert.rejects(postProof(f.cfg, { target: join(f.root, "clip.bin") }, f.conf), /is not text: upload it to GitHub/);

  assert.match(await postProof(f.cfg, { target: url }, f.conf), /proof of [0-9a-f]{7} posted on #7/);
  const [comment] = f.world().comments;
  assert.equal(comment, proofComment(head, url));
  assert.ok(comment.split("\n")[0].includes(head));
  assert.deepEqual(proofOf([{ body: comment, url: "u" }], f.cfg.proof_marker), { sha: head, url: "u" });

  writeFileSync(join(f.root, "proof.md"), `Login redirect, before and after:\n\n${url}\n`);
  assert.match(await postProof(f.cfg, { target: join(f.root, "proof.md"), pr: 7 }, f.conf), /posted on #7/);
  assert.match(f.world().comments[1], /^Proof of [0-9a-f]{40}\n\nLogin redirect/);

  f.git(f.dir, "commit", "-q", "--allow-empty", "-m", "more");
  await assert.rejects(postProof(f.cfg, { target: url }, f.conf), /Push your commits with `rex-effort pr` first/);
});

test("pr titles a long, multi-line task by its first line only", (t) => {
  const f = fixture(t);
  f.setRec({ task: "Fix the login redirect after the session expires and the user is sent back to a page " + "x".repeat(60) + "\n\nThe rest of the brief." });
  openPr(f.cfg, {}, f.conf);
  const title = f.world().pr.title;
  assert.match(title, /^DEV-42: Fix the login redirect/);
  assert.ok(!title.includes("\n") && !title.includes("rest of the brief"));
  assert.ok(title.length <= "DEV-42: ".length + 80, title);
});

test("checks on a PR with no CI at all is not an error; done for a report-only burst never asks GitHub", async (t) => {
  const f = fixture(t);
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head: f.git(f.dir, "rev-parse", "HEAD") });
  const r = await checksReport(f.cfg, {}, f.conf, 0);
  assert.match(r.text, /#7 open, checks none/);
  assert.doesNotMatch(r.text, /gh pr checks failed/);

  // A burst in a checkout whose origin is not GitHub, finishing on its report alone.
  f.git(f.dir, "remote", "set-url", "origin", f.bare);
  f.setRec({ checks: ["report"] });
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done\n");
  const before = existsSync(join(f.root, "bin", "calls")) ? f.calls().length : 0;
  assert.equal(await doneDefault(f.cfg, f.conf), f.report);
  assert.equal(existsSync(join(f.root, "bin", "calls")) ? f.calls().length : 0, before);
});

test("proof post refuses a closed PR and a missing target with the starter's texts", async (t) => {
  const f = fixture(t);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head });
  process.chdir(f.dir);
  await assert.rejects(postProof(f.cfg, {}, f.conf), /is not a file or a URL/);
  await assert.rejects(postProof(f.cfg, { target: join(f.root, "nope.md") }, f.conf), /nope\.md is not a file or a URL/);
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "CLOSED" } });
  await assert.rejects(postProof(f.cfg, { target: "https://github.com/user-attachments/assets/1" }, f.conf), /#7 is closed: proof goes on an open PR/);
});

test("status polling and proof scope use the caller's recorded Git checkout without running finish effects", async t => {
  const f = fixture(t);
  f.setWorld({ pr: currentPr, head: f.git(f.dir, "rev-parse", "HEAD"), ci: "PENDING" });
  const before = readFileSync(f.cfg.state, "utf8");
  const observed = await runFinishOperation(f.cfg, "pr.status", typedCaller);
  assert.equal(observed.status, "observed");
  if (observed.status === "observed") {
    assert.deepEqual(observed.pr, { n: 7, state: "OPEN", ci: "PENDING" });
    assert.match(observed.message ?? "", /pending/i);
  }
  assert.equal(readFileSync(f.cfg.state, "utf8"), before);
  assert.ok(f.calls().some(args => args[1] === "graphql"));
  assert.ok(!f.calls().some(args => args[0] === "pr" && args[1] === "checks"));

  const url = { ...typedCaller, cwd: f.dir, target: "https://example.invalid/proof" };
  assert.deepEqual(await runFinishOperation(f.cfg, "proof.scope", url), { mode: "hosted" });
  assert.deepEqual(await runFinishOperation(f.cfg, "proof.scope", { ...url, cwd: f.root }), { mode: "caller" });
  assert.deepEqual(await runFinishOperation(f.cfg, "proof.scope", { ...url, target: "proof.md" }), { mode: "caller" });
  const calls = f.calls().length;
  const refused = await runFinishOperation(f.cfg, "proof.post", { ...url, cwd: f.root }, { hosted: true });
  assert.equal(refused.status, "refused");
  assert.equal(f.calls().length, calls);
});

test("checks --wait right after a push waits for CI to start, but not forever in a repository with none", async (t) => {
  const f = fixture(t);
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head: f.git(f.dir, "rev-parse", "HEAD"), ciSeq: ["", "", "PENDING", "SUCCESS"] });
  const r = JSON.parse((await checksReport(f.cfg, { wait: true, json: true }, f.conf, 0)).text);
  assert.equal(r.pr.ci, "SUCCESS");
  assert.ok(!r.left.some((l: string) => /checks are/.test(l)));

  f.setWorld({ ci: "", ciSeq: [] });
  const graphql = () => f.calls().filter((c) => c[1] === "graphql").length;
  const before = graphql();
  const none = JSON.parse((await checksReport(f.cfg, { wait: true, json: true }, f.conf, 0)).text);
  assert.equal(none.pr.ci, "");
  assert.equal(graphql() - before, 5);
});

test("pr refuses a merged PR before it pushes, so a deleted branch is not recreated", (t) => {
  const f = fixture(t);
  f.setWorld({ pr: { title: "DEV-42: fix login", branch: "dev-42", base: "main", state: "MERGED" } });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /#7 is already merged/);
  assert.throws(() => f.git(f.bare, "rev-parse", "--verify", "-q", "refs/heads/dev-42"));
});

test("proof post --pr N refuses a detached checkout that is not at the PR's head", async (t) => {
  const f = fixture(t);
  f.git(f.dir, "commit", "-q", "--allow-empty", "-m", "newer");
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head: f.git(f.dir, "rev-parse", "HEAD") });
  f.git(f.dir, "checkout", "-q", "--detach", "HEAD~1");
  process.chdir(f.dir);
  await assert.rejects(postProof(f.cfg, { target: "https://github.com/user-attachments/assets/1", pr: 7 }, f.conf), /#7's head is/);
  assert.deepEqual(f.world().comments, []);
});

test("done for a burst with no branch of its own leaves its PR checks to the engine", async (t) => {
  const f = fixture(t);
  f.setRec({ branch: null, checks: ["pr", "green", "report"] });
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done\n");
  assert.equal(await doneDefault(f.cfg, f.conf), f.report);
  const r = await checksReport(f.cfg, {}, f.conf, 0);
  assert.equal(r.left, 0);
  assert.match(r.text, /DEV-42 has no branch of its own/);
});

test("finish commands leave a detached burst's frozen PR checks to the Board", async (t) => {
  const f = fixture(t);
  f.git(f.dir, "checkout", "-q", "--detach");
  const checks = ["pr", "green", "proof", "report"];
  const { finish } = freezeFinishContract(checks, {}, f.dir, null);
  assert.equal(finish.intent, "pr");
  f.setRec({ branch: null, checks, finish_contract: finish });
  const missing = await checksReport(f.cfg, { json: true }, f.conf, 0);
  assert.equal(missing.left, 1);
  assert.deepEqual(JSON.parse(missing.text).finish.map((check: { name: string }) => check.name), ["report"]);
  await assert.rejects(doneDefault(f.cfg, f.conf), /not finished \(write your report to [^;]*\)\./);

  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done\n");
  assert.equal(await doneDefault(f.cfg, f.conf), f.report);
  const report = await checksReport(f.cfg, {}, f.conf, 0);
  assert.equal(report.left, 0);
  assert.match(report.text, /DEV-42 has no branch of its own/);
  assert.equal(existsSync(join(f.root, "bin", "calls")), false);

  const spawn = JSON.parse(readFileSync(f.cfg.state, "utf8")).spawned["block:me"];
  assert.deepEqual(unmet({ name: "DEV-42", spawn, prs: [] }).map(([check]) => check), ["pr"]);
});

test("what finish commands and done say to an agent comes from texts.finish_commands", async (t) => {
  const f = fixture(t);
  const texts = f.conf.texts.finish_commands;
  Object.assign(texts, { no_block: "NO BLOCK", no_github: "NO GITHUB {dir}", pr_no_remote: "NO REMOTE {dir}", recorded: "REC {kind} {name}", pr_opened: "OPENED {branch} {url}", pr_updated: "UPDATED {branch} #{n} {url}", proof_posted: "POSTED {head} #{n} {url}" });
  assert.match(openPr(f.cfg, {}, f.conf), /^OPENED dev-42 https:\/\/github.com\/owner\/r\/pull\/7$/);
  f.setWorld({ head: f.git(f.dir, "rev-parse", "HEAD") });
  assert.match(openPr(f.cfg, {}, f.conf), /^UPDATED dev-42 #7 /);
  process.chdir(f.dir);
  assert.match(await postProof(f.cfg, { target: "https://github.com/user-attachments/assets/1" }, f.conf), /^POSTED [0-9a-f]{7} #7 /);
  assert.equal(signal(f.cfg, "ask", "ready?", texts), "REC ask DEV-42");
  const plain = join(f.root, "plain"); // a checkout whose origin is not GitHub (origins are cached per checkout)
  f.git(f.root, "init", "-q", "-b", "dev-42", plain);
  f.setRec({ dir: plain });
  assert.throws(() => openPr(f.cfg, {}, f.conf), new RegExp("^Error: NO REMOTE " + plain + "$"));
  delete process.env.REX_BLOCK;
  assert.throws(() => signal(f.cfg, "done", "x", texts), /^Error: NO BLOCK$/);
  assert.throws(() => openPr(f.cfg, {}, f.conf), /^Error: NO BLOCK$/);
});

test("ask and done TEXT still record when the burst settings do not load, in the starter's words", (t) => {
  const f = fixture(t);
  const broken = join(f.root, "burst.json"); // a hand-edited ~/.rex-effort/burst.json with a typo
  writeFileSync(broken, "{ oops");
  assert.equal(signal(f.cfg, "ask", "stuck", finishTexts(f.cfg, broken)), "ask recorded for DEV-42: the engine tells the orchestrator");
  writeFileSync(broken, JSON.stringify({ texts: { finish_commands: { recorded: "MINE {kind}" } } }));
  assert.equal(finishTexts(f.cfg, broken).recorded, "MINE {kind}");
});

test("pr opens a follow-up burst's PR when the same branch name had an earlier, merged PR", async (t) => {
  const f = fixture(t);
  f.setWorld({ pr: { title: "DEV-42: first", branch: "dev-42", base: "main", state: "MERGED", createdAt: "2026-01-01T00:00:00Z" } });
  f.setRec({ at: "2026-02-01T00:00:00.000Z" });
  assert.match((await checksReport(f.cfg, {}, f.conf, 0)).text, /no pull request yet/);
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished/);
  assert.match(openPr(f.cfg, {}, f.conf), /pushed dev-42; opened/);
  assert.equal(f.world().pr.state, "OPEN");
  // This burst's own PR, merged after it started, is still its PR.
  f.setWorld({ pr: { ...f.world().pr, state: "MERGED", createdAt: "2026-02-02T00:00:00Z" } });
  assert.throws(() => openPr(f.cfg, {}, f.conf), /#7 is already merged/);
});

test("pr gives GitHub a base only when it is a branch there", (t) => {
  const f = fixture(t);
  for (const base of ["v1.0", "upstream/main", "HEAD~1", "main~1", "local-only", "HEAD", "abc1234"]) {
    f.setWorld({ pr: null });
    f.setRec({ base });
    openPr(f.cfg, {}, f.conf);
    const create = f.calls().findLast((c) => c[1] === "create");
    assert.ok(!create.includes("--base"), base + ": " + create.join(" "));
    assert.match(f.world().pr.body, /onto the default branch\./);
  }
  f.setWorld({ pr: null, branches: ["main", "release/2"] });
  f.setRec({ base: "origin/release/2" });
  openPr(f.cfg, {}, f.conf);
  assert.equal(f.world().pr.base, "release/2");
});

test("pr says so when the push outlasts its limit, and names --force when the push is not a fast-forward", (t) => {
  const f = fixture(t);
  const hooks = join(f.root, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nexec sleep 3\n");
  chmodSync(join(hooks, "pre-push"), 0o755);
  f.git(f.dir, "config", "core.hooksPath", hooks);
  assert.throws(() => openPr(f.cfg, {}, f.conf, 300), /^Error: git push did not finish in 0 minutes \(a pre-push hook/);
  assert.equal(f.world().pr, null);
  f.git(f.dir, "config", "--unset", "core.hooksPath");

  openPr(f.cfg, {}, f.conf);
  f.setWorld({ head: f.git(f.dir, "rev-parse", "HEAD") });
  f.git(f.dir, "commit", "-q", "--amend", "--allow-empty", "-m", "fix, reworded");
  assert.throws(() => openPr(f.cfg, {}, f.conf), /^Error: .*dev-42.*`rex-effort pr --force`/);
  // A pre-push hook that prints a test run first does not hide the rejection, and one that fails shows its last lines.
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nfor i in $(seq 1 60); do echo \"test $i passed ....................\"; done >&2\n");
  f.git(f.dir, "config", "core.hooksPath", hooks);
  assert.throws(() => openPr(f.cfg, {}, f.conf), /^Error: .*dev-42.*`rex-effort pr --force`/);
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nfor i in $(seq 1 60); do echo \"test $i passed ....................\"; done\necho 'test 61 FAILED: boom'; exit 1\n");
  assert.throws(() => openPr(f.cfg, { force: true }, f.conf), /test 61 FAILED: boom/);
  f.git(f.dir, "config", "--unset", "core.hooksPath");
  assert.match(openPr(f.cfg, { force: true }, f.conf), /#7 updated/);
  assert.equal(f.git(f.bare, "rev-parse", "dev-42"), f.git(f.dir, "rev-parse", "HEAD"));
  // Someone else moved origin's branch since: --force (with lease) does not overwrite it, and the text says what to do.
  const theirs = f.world().head; // the commit first pushed
  f.git(f.bare, "update-ref", "refs/heads/dev-42", theirs);
  f.git(f.dir, "commit", "-q", "--amend", "--allow-empty", "-m", "fix, reworded again");
  assert.throws(() => openPr(f.cfg, { force: true }, f.conf), /^Error: .*git fetch origin.*merge origin\/dev-42/);
  assert.equal(f.git(f.bare, "rev-parse", "dev-42"), theirs);
});

test("done straight after pr gives CI its minute to register before it judges green", async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done\n");
  f.setWorld({ pr: { title: "DEV-42", branch: "dev-42", base: "main", state: "OPEN" }, head: f.git(f.dir, "rev-parse", "HEAD"), ciSeq: ["", "", "PENDING"] });
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /checks are pending on #7/);
  f.setWorld({ ci: "", ciSeq: [] }); // a repository with no CI still records
  assert.equal(await doneDefault(f.cfg, f.conf, 0), f.report);
});

test("pr keeps a task that mentions {base} or {name} as written in the body", (t) => {
  const f = fixture(t);
  f.setRec({ task: "Document the {base} and {name} placeholders" });
  openPr(f.cfg, {}, f.conf);
  assert.match(f.world().pr.body, /^Document the \{base\} and \{name\} placeholders\n\nFrom burst DEV-42, onto main\./);
});

test("a burst on the default profile in a repo with no remote finishes on its commits and report, with no PR", async (t) => {
  const f = fixture(t);
  f.git(join(f.root, "main"), "remote", "remove", "origin"); // a fresh local repo: no remote at all
  assert.deepEqual(f.conf.checks[f.conf.profiles[f.conf.default].until], ["pr", "green", "report"]);
  // `pr` says there is nothing to push instead of asking for an origin, and pushes nothing.
  assert.throws(() => openPr(f.cfg, {}, f.conf), /has no GitHub origin, so there is no pull request to open.*rex-effort done.*Do not add a remote/);
  const r = await checksReport(f.cfg, {}, f.conf, 0);
  assert.match(r.text, /^.*wt has no GitHub origin, so DEV-42 has no pull request to open/);
  assert.equal(r.left, 1);
  assert.match(r.text, /left: write your report to .*DEV-42\.md$/);
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished \(write your report to [^;]*\)\./);
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# done, committed locally\n");
  assert.equal(await doneDefault(f.cfg, f.conf, 0), f.report);
  assert.equal(existsSync(join(f.root, "bin", "calls")), false, "GitHub is never asked");

  // The engine judges it the same way: finished, not "Unfinished: open the pull request", and never nudged.
  const rec = JSON.parse(readFileSync(f.cfg.state, "utf8")).spawned["block:me"];
  const b: Record<string, any> = { id: "block:me", name: "DEV-42", role: "agent", state: "idle", since: "2026-01-01T00:00:00Z", spawn: rec, prs: [] };
  assert.deepEqual(unmet(b, {}, f.conf.texts), []);
  const st = { nudged: { "block:me": { n: f.cfg.nudge_max, at: "x" } }, answered: {}, done_seen: {} };
  assert.deepEqual(triage(f.cfg, [b], st, f.conf)[0], [], "no 'still unfinished after 3 nudges'");
  assert.equal(b.unfinished, "");
  assert.deepEqual(dueNudges(f.cfg, [b], { nudged: {} }, f.conf), []);
});

test("current durable completion survives an absent notification, but not newer work or an unmet report", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "reports"), { recursive: true });
  writeFileSync(f.report, "synthetic report");
  const id = "block:me", at = "2026-12-16T05:00:00Z";
  const st: Record<string, any> = { nudged: {}, answered: {}, done_seen: {}, waited: {} };
  const block: Record<string, any> = { id, name: "DEV-42", role: "agent", state: "", done: "", prs: [],
    spawn: { checks: ["report"], report: f.report } };
  const status = (reported = false) => {
    triage(f.cfg, [block], st, f.conf);
    return blockStatus(block as StatusBlock, { asks: false, reported });
  };
  assert.equal(status(), "idle", "a report file alone is not a current completion");
  advanceWork(st, id, at, "finished");
  assert.equal(status(), "done");
  block.spawn.report = join(f.root, "missing-report");
  assert.equal(status(), "unfinished", "unmet current finish checks still take precedence");
  block.spawn.report = f.report;
  block.state = "idle";
  block.since = "2026-12-16T05:01:00Z";
  signals(f.cfg, [block], st, true, []);
  assert.deepEqual(st.waited[id], { at });
  assert.equal(status(), "done");
  block.state = "working";
  signals(f.cfg, [block], st, true, []);
  assert.deepEqual(st.waited[id], { at, over: true });
  assert.equal(status(), "working");
  block.state = "";
  assert.equal(status(), "idle", "observed new Rex work supersedes the exact old DONE after its audit entry is gone");
  delete st.waited[id];
  advanceWork(st, id, "2026-12-16T06:00:00Z");
  assert.equal(status(true), "idle", "the durable new round outranks a stale Done notification");
});

test("work resumed directly in the terminal stays resumed through a later question, a rotated log and a repeated DONE", t => {
  const f = fixture(t);
  const id = "block:me";
  const block: Record<string, any> = { id, name: "DEV-42", role: "agent", state: "", since: "", prs: [], spawn: { checks: [] } };
  const at = (minute: number) => new Date(Date.now() + minute * 60_000).toISOString();
  const observe = (state: string, since: string, log?: Record<string, any>[]) => {
    Object.assign(block, { state, since });
    const st = loadState(f.cfg);
    signals(f.cfg, [block], st, true, log);
    triage(f.cfg, [block], st, f.conf);
    return blockStatus(block as StatusBlock, { asks: false });
  };
  const signalAs = (kind: string, text: string) => record(f.cfg, kind, { by: id, block: id, text });

  signalAs("done", "Finished");
  assert.equal(observe("idle", at(1)), "done");
  assert.equal(observe("working", at(2)), "working", "you typed in its terminal, so no send is recorded");
  const ask = JSON.parse(signalAs("ask", "Which path?"));
  assert.equal(observe("idle", at(3)), "idle", "a later question supersedes the report");
  assert.equal(observe("working", at(4)), "working", "you answered in its terminal");
  assert.deepEqual(loadState(f.cfg).waited[id], { at: ask.at, over: true });
  assert.equal(observe("idle", at(5)), "idle", "the answered question does not bring the old report back");
  assert.equal(observe("idle", at(5), []), "idle", "nor does losing the audit log");
  assert.equal(observe("idle", at(6), []), "idle");

  signalAs("done", "Finished");
  assert.equal(observe("idle", at(7)), "done", "the same words after new work are a new report");
  const round = loadState(f.cfg).work_rounds[id].number;
  signalAs("done", "Finished");
  assert.equal(loadState(f.cfg).work_rounds[id].number, round, "a repeat without new work is not");
});

test("an accepted burst is not unfinished and gets no more nudges, until it does new work", (t) => {
  const f = fixture(t); // a GitHub origin, and no PR opened
  const rec = JSON.parse(readFileSync(f.cfg.state, "utf8")).spawned["block:me"];
  const block = (st: Record<string, any>): Record<string, any> => ({
    id: "block:me", name: "DEV-42", role: "agent", state: "idle", since: "2026-01-01T00:00:00Z", spawn: rec, prs: [],
    verdict: st.verdicts?.["block:me"] ?? null, signal: { action: "done", at: "2026-01-01T00:00:00Z", text: "done" }, done: "done",
  });
  const st: Record<string, any> = { nudged: {}, answered: {}, done_seen: {} };
  let b = block(st);
  triage(f.cfg, [b], st, f.conf);
  assert.match(b.unfinished, /open the pull request with `rex-effort pr`/);
  assert.match(dueNudges(f.cfg, [b], st, f.conf)[0]?.[1] ?? "", /You are not finished.*rex-effort pr/);

  // The orchestrator accepts the local commit as the handoff (the human said no PR).
  putVerdict(st, "block:me", "accepted", "local commit is the handoff", { at: "2026-01-01T00:00:00Z" }, "orch", "2026-01-01T00:01:00Z");
  st.nudged["block:me"] = { n: f.cfg.nudge_max, at: "x" };
  b = block(st);
  const [asks] = triage(f.cfg, [b], st, f.conf);
  assert.equal(b.unfinished, "");
  assert.deepEqual(b.left, []);
  assert.deepEqual(asks, [], "no 'still unfinished after 3 nudges' Needs you");
  delete b.left; // dueNudges judges on its own too
  assert.deepEqual(dueNudges(f.cfg, [b], { nudged: {} }, f.conf), []);

  // New work after the acceptance (a send, or a later DONE) ends it, and what is left counts again.
  st.verdicts["block:me"].stale_at = "2026-01-01T00:02:00Z";
  b = block(st);
  triage(f.cfg, [b], st, f.conf);
  assert.match(b.unfinished, /open the pull request/);
  assert.equal(b.left.length, 2, "pr and report are left again");
});

test("the private delivery engine keeps explicit configuration, proof files, and GitHub account scope local", t => {
  const f = fixture(t);
  const tools = join(f.root, "bin");
  const engine = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const selection = join(f.root, "unregistered effort.json");
  const gitConfig = join(f.root, "caller.gitconfig");
  const accountConfig = join(f.root, "caller account");
  const hooks = join(f.root, "local-hooks");
  const hookLog = join(f.root, "hook-used");
  const accountLog = join(f.root, "account-used");
  const rex = join(tools, "rex");
  writeFileSync(rex, `#!${process.execPath}
const rows = { sessions: [{ label: "S", session_id: "session:fixture" }] };
const block = { blocks: [{ block: { block_id: "block:me", creator_name: "com.superlogical.terminal" } }] };
console.log(JSON.stringify(process.argv[2] === "session" ? rows : block));
`, { mode: 0o700 });
  writeFileSync(selection, JSON.stringify({ session: "S", state: f.cfg.state }));
  mkdirSync(hooks);
  writeFileSync(gitConfig, "[core]\n\thooksPath = " + JSON.stringify(hooks) + "\n");
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\n: > " + JSON.stringify(hookLog) + "\n", { mode: 0o700 });
  writeFileSync(join(tools, "gh"), FAKE_GH.replace("const save =", () =>
    'if (process.env.GH_CONFIG_DIR === ' + JSON.stringify(accountConfig) + ') fs.writeFileSync(' + JSON.stringify(accountLog) + ', "");\nconst save ='));
  const privateOperation = (op: string, params: object, scope = selection) => JSON.parse(execFileSync(process.execPath, [engine, "caller-delivery"], {
    cwd: f.dir, encoding: "utf8", input: JSON.stringify({ selection: scope, request: { version: 1, id: 1, op, params } }),
    env: { ...process.env, HOME: f.root, REX_EFFORT_HOME: f.root, GH_CONFIG_DIR: accountConfig, GIT_CONFIG_GLOBAL: gitConfig },
  }));
  const selected = privateOperation("caller.resolve", {}).result;
  assert.deepEqual(selected, { effort: "unregistered effort", block: "block:me" });
  assert.equal(privateOperation("pr.open", { ...selected, format: "text" }).result.status, "created");
  assert.ok(existsSync(hookLog));
  assert.ok(existsSync(accountLog));
  const head = f.git(f.dir, "rev-parse", "HEAD");
  assert.equal(f.git(f.bare, "rev-parse", "refs/heads/dev-42"), head);
  f.setWorld({ head, ci: "PENDING" });
  assert.deepEqual(privateOperation("pr.status", selected).result.pr, { n: 7, state: "OPEN", ci: "PENDING" });
  const content = "https://github.com/user-attachments/assets/private-proof";
  writeFileSync(join(f.dir, "proof.md"), content);
  const proof = { ...selected, cwd: f.dir, target: "proof.md", pr: 7, format: "text" };
  assert.equal(privateOperation("proof.post", proof).result.status, "posted");
  assert.equal(privateOperation("proof.post", proof).result.status, "already_posted");
  assert.deepEqual(f.world().comments, [proofComment(head, content)]);
  assert.equal(f.calls().filter(([, action]) => action === "create").length, 1);
  assert.equal(f.calls().filter(([, action]) => action === "comment").length, 1);
  assert.equal(privateOperation("proof.post", proof, join(f.root, "missing.json")).error.code, "invalid_request");
  assert.equal(privateOperation("proof.post", { ...proof, cwd: f.root }).error.code, "invalid_request");
});

test("a burst that changed nothing finishes on its report, and needs its PR again once it changes something", async (t) => {
  const f = fixture(t);
  const head = f.git(f.dir, "rev-parse", "HEAD");
  // The checkout already held the person's untracked folder when the burst started: that is not the burst's change.
  mkdirSync(join(f.dir, "theirs"));
  writeFileSync(join(f.dir, "theirs", "report.json"), "{}");
  f.setRec({ start: { head, dirty: ["theirs/report.json"] } });
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# looked, changed nothing\n");
  const spawned = () => JSON.parse(readFileSync(f.cfg.state, "utf8")).spawned["block:me"];

  assert.equal(await doneDefault(f.cfg, f.conf, 0), f.report);
  assert.equal(spawned().nothing_to_publish, true);
  assert.deepEqual(finishChecks(spawned()), ["report"]);

  // A file of its own is work a PR should hold.
  writeFileSync(join(f.dir, "mine.txt"), "x");
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished/);
  assert.equal(spawned().nothing_to_publish, undefined);
  assert.deepEqual(finishChecks(spawned()), ["pr", "green", "report"]);

  // So is a commit.
  rmSync(join(f.dir, "mine.txt"));
  f.git(f.dir, "commit", "-q", "--allow-empty", "-m", "more");
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished/);

  // A burst recorded before starts were kept still needs its PR.
  f.setRec({});
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished/);
});

test("an edit to a path that was already changed when the burst started is the burst's own", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.dir, "shared.txt"), "the person's draft");
  f.setRec({ start: checkoutStart(f.dir) });
  mkdirSync(join(f.root, "reports"));
  writeFileSync(f.report, "# report\n");
  assert.equal(await doneDefault(f.cfg, f.conf, 0), f.report);

  writeFileSync(join(f.dir, "shared.txt"), "the person's draft, changed by the burst");
  await assert.rejects(doneDefault(f.cfg, f.conf, 0), /not finished/);
});
