// EFT-400: a registered effort without a project joins an existing one only by an explicit, recorded request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Bag } from "./core.ts";
import type { EffortProject, EffortProjectAssign, ProvisioningReceipt } from "../shared/provisioning.ts";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "effort-assign-")));
const bin = join(scratch, "bin"), listing = join(scratch, "rex.json"), calls = join(scratch, "rex-calls");
mkdirSync(bin);
// Rex answers from a file, logs every call, and exits 1 for anything but the reads an assignment may make.
writeFileSync(join(bin, "rex"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(listing)}, "utf8"));
fs.appendFileSync(${JSON.stringify(calls)}, args.slice(0, 2).join(" ") + "\\n");
if (args[0] === "session" && args[1] === "list") console.log(JSON.stringify({ sessions: state.sessions }));
else if (args[0] === "do") {
  const { sid, name } = JSON.parse(args.at(-1));
  if (name !== undefined) {
    const s = state.sessions.find(s => (name.startsWith("session:") ? s.session_id : s.label) === name);
    console.log(JSON.stringify(s ? { sid: s.session_id, label: s.label } : {}));
  } else if (state.blocks === null) process.exit(1);
  else console.log(JSON.stringify({ view: { windows: [] }, blocks: (state.blocks[sid] ?? []).map((cwd, i) => ({
    block: { block_id: "block:" + i, label: "Orchestrator", creator_name: "com.superlogical.terminal" },
    process: { foreground: { cwd, name: "fixture" } }, status: { records: [] }, screen: { content: "" } })) }));
} else { console.error("unexpected Rex call", args); process.exit(1); }
`, { mode: 0o700 });
process.env.PATH = bin + ":" + process.env.PATH;
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
const { runWorkflowOperation } = await import("./provisioningOperations.ts");
const { assignEffortProject } = await import("./projectAssignment.ts");
const { projectConfig, projectConfigUpdate } = await import("./projectConfig.ts");
const { acquireLock, loadConfig } = await import("./core.ts");
const { portfolio } = await import("./model.ts");
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const efforts = join(scratch, "config", "efforts");
const file = (name: string) => join(efforts, name + ".json");
const saved = (name: string) => JSON.parse(readFileSync(file(name), "utf8")) as Bag;
const effort = (name: string, fields: Bag) => {
  mkdirSync(efforts, { recursive: true });
  writeFileSync(file(name), JSON.stringify(fields));
};
const rex = (sessions: [string, string][], blocks: Record<string, string[]> | null = {}) =>
  writeFileSync(listing, JSON.stringify({ sessions: sessions.map(([session_id, label]) => ({ session_id, label })), blocks }));
const folder = (name: string) => { const path = join(scratch, name); mkdirSync(path, { recursive: true }); return path; };
const keyOf = (root: string) => JSON.stringify(["local", root]);
const inspect = async (name: string) =>
  await runWorkflowOperation("effort.project.inspect", { host: "local", effort: name } as never) as EffortProject;
const assign = async (params: Omit<EffortProjectAssign, "host">) =>
  await runWorkflowOperation("effort.project.assign", { host: "local", ...params }) as ProvisioningReceipt;
const lookup = async (requestId: string) => await runWorkflowOperation("provisioning.lookup", { requestId }) as ProvisioningReceipt;
const receipt = (id: string) => join(scratch, "state", "provisioning-receipts", id + ".json");
const problem = (result: ProvisioningReceipt) => result.phase === "failed" ? result.problem?.code : result.phase;

let sequence = 0;
/** One effort per project (atlas, beacon) and one registered effort with neither, each in its own live session. */
function fixture() {
  rmSync(join(scratch, "config"), { recursive: true, force: true });
  rmSync(join(scratch, "state"), { recursive: true, force: true });
  rmSync(calls, { force: true });
  const atlas = folder("atlas-" + ++sequence), beacon = folder("beacon-" + sequence);
  effort("Atlas", { session: "Atlas", session_id: "session:atlas", project: { host: "local", root: atlas } });
  effort("Beacon", { session: "Beacon", session_id: "session:beacon", project: { host: "local", root: beacon } });
  effort("Loose", { session: "Loose", session_id: "session:loose", orchestrator: null, tickets: ["EFT-1"], custom: { kept: true } });
  rex([["session:atlas", "Atlas"], ["session:beacon", "Beacon"], ["session:loose", "Loose"]], { "session:loose": [atlas] });
  return { atlas, beacon };
}
async function selection(name: string, root: string, requestId: string): Promise<Omit<EffortProjectAssign, "host">> {
  const shown = await inspect(name);
  return { requestId, effort: name, session: shown.session!, revision: shown.revision, project: keyOf(root) };
}

test("an assignment writes only the association, regroups the portfolio and leaves sessions, checkouts and history alone", async () => {
  const { atlas, beacon } = fixture();
  const checkout = folder("worktree");
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], { encoding: "utf8" });
  git("init", "-qb", "main");
  git("commit", "--allow-empty", "-qm", "history");
  writeFileSync(join(checkout, "draft.txt"), "uncommitted");
  const state = join(scratch, "state", "Loose");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "state.json"), JSON.stringify({ spawned: { "block:0": { profile: "ui", checkout } }, transcripts: { "block:0": { session_id: "thread" } } }));
  writeFileSync(join(state, "actions.jsonl"), '{"action":"done"}\n');
  const untouched = () => [readFileSync(join(state, "state.json"), "utf8"), readFileSync(join(state, "actions.jsonl"), "utf8"),
    git("rev-parse", "HEAD"), git("status", "--porcelain"), readdirSync(checkout).sort().join(), readFileSync(listing, "utf8")];
  const before = { files: untouched(), config: saved("Loose"), atlas: saved("Atlas") };

  const shown = await inspect("Loose");
  assert.equal(shown.project, null, "a block running in a project's folder is not an assignment");
  assert.equal(shown.problem, undefined);
  assert.deepEqual(shown.projects.map(p => p.key), [keyOf(atlas), keyOf(beacon)]);
  const grouped = async () => Object.fromEntries((await portfolio()).map(row => [row.name, row.projectKey]));
  assert.equal((await grouped()).Loose, undefined);

  rmSync(calls);
  const result = await assign({ requestId: "assign-1", effort: "Loose", session: shown.session!, revision: shown.revision, project: keyOf(beacon) });
  assert.equal(result.phase, "complete", JSON.stringify(result));
  if (result.phase === "complete") assert.deepEqual(result.effort.project, { key: keyOf(beacon), name: shown.projects[1]!.name });
  assert.deepEqual([...new Set(readFileSync(calls, "utf8").trim().split("\n"))], ["session list"], "Rex is only read");
  const { project, _project_assignment: mark, ...rest } = saved("Loose");
  assert.deepEqual(project, { host: "local", root: beacon });
  assert.equal(mark.requestId, "assign-1");
  assert.deepEqual(rest, before.config, "every other field of the effort survives");
  assert.deepEqual(saved("Atlas"), before.atlas);
  assert.deepEqual(untouched(), before.files);
  assert.deepEqual(await grouped(), { Atlas: keyOf(atlas), Beacon: keyOf(beacon), Loose: keyOf(beacon) });
  assert.deepEqual(readdirSync(efforts).filter(name => !name.endsWith(".lock")).sort(), ["Atlas.json", "Beacon.json", "Loose.json"]);
});

test("a lost reply replays to the same result, and a second request for the same project reuses it", async () => {
  const { atlas, beacon } = fixture();
  const params = await selection("Loose", atlas, "retry-1");
  const first = await assign(params);
  const written = readFileSync(file("Loose"), "utf8");
  assert.deepEqual(await assign(params), first);
  assert.deepEqual(await lookup("retry-1"), first);
  await assert.rejects(assign({ ...params, project: keyOf(beacon) }), /already belongs to different provisioning parameters/);
  const again = await assign({ ...params, requestId: "retry-2" });
  assert.equal(again.phase, "complete");
  if (again.phase === "complete") assert.equal(again.effort.disposition, "reused");
  assert.equal(readFileSync(file("Loose"), "utf8"), written, "no retry rewrites the config");
});

test("only one of two different concurrent assignments wins and the other changes nothing", async () => {
  const { atlas, beacon } = fixture();
  const params = await selection("Loose", atlas, "race-1");
  const results = await Promise.all([assign(params), assign({ ...params, requestId: "race-2", project: keyOf(beacon) })]);
  assert.deepEqual(results.map(problem).sort(), ["already_assigned", "complete"]);
  const winner = results.find(r => r.phase === "complete")!;
  if (winner.phase === "complete") assert.equal(keyOf(saved("Loose").project.root), winner.effort.project!.key);
  assert.equal(saved("Loose")._project_assignment.requestId, winner.requestId);
});

test("a stale revision, another project and an unknown or deleted project are refused without a write", async () => {
  const { atlas, beacon } = fixture();
  const params = await selection("Loose", atlas, "stale-1");
  effort("Loose", { ...saved("Loose"), orchestrator: "Lead" });
  assert.equal(problem(await assign(params)), "revision_conflict");
  effort("Loose", { ...saved("Loose"), orchestrator: null, nudge_max: 9 });
  assert.equal((await inspect("Loose")).revision, params.revision, "an unrelated setting is not a conflict");

  const before = readFileSync(file("Loose"), "utf8");
  assert.equal(problem(await assign({ ...params, requestId: "missing-1", project: keyOf(join(scratch, "nowhere")) })), "project_missing");
  const bare = folder("not-a-project");
  assert.equal(problem(await assign({ ...params, requestId: "missing-2", project: keyOf(bare) })), "project_missing", "a folder is not a project");
  rmSync(beacon, { recursive: true });
  assert.equal(problem(await assign({ ...params, requestId: "missing-3", project: keyOf(beacon) })), "project_missing");
  assert.deepEqual((await inspect("Loose")).projects.map(p => p.key), [keyOf(atlas)]);
  assert.equal(readFileSync(file("Loose"), "utf8"), before);

  assert.equal(problem(await assign({ ...params, requestId: "other", effort: "Beacon", session: "session:beacon" })), "already_assigned");
  assert.equal(saved("Beacon").project.root, beacon, "an assigned effort is never moved");
});

test("only the exact recorded and live session can be assigned", async () => {
  const { atlas } = fixture();
  const params = await selection("Loose", atlas, "session-1");
  assert.equal(problem(await assign({ ...params, session: "session:atlas" })), "session_changed");
  rex([["session:atlas", "Atlas"], ["session:recreated", "Loose"]]);
  assert.equal(problem(await assign({ ...params, requestId: "session-2" })), "session_changed", "a same-named replacement is another session");
  assert.equal(problem(await assign({ ...params, requestId: "session-3", session: "session:recreated" })), "session_changed");
  assert.equal((await inspect("Loose")).problem?.code, "session_changed");
  effort("Twin", { session: "Twin", session_id: "session:loose" });
  rex([["session:loose", "Loose"]]);
  assert.equal(problem(await assign({ ...params, requestId: "session-4" })), "session_shared");
  rmSync(file("Twin"));
  effort("Loose", { session: "Loose" });
  assert.equal(problem(await assign({ ...params, requestId: "session-5" })), "session_unrecorded");
  assert.equal(saved("Loose").project, undefined);
  const unknown = await assign({ ...params, requestId: "session-6", effort: "loose-label" });
  assert.equal(unknown.phase, "failed");
  if (unknown.phase === "failed") assert.match(unknown.message, /not a registered effort/);
  await assert.rejects(inspect("Nobody"), /not a registered effort/);
});

test("a project already shown through the orchestrator's folder counts, and an unreadable one is never overwritten", async () => {
  const { atlas, beacon } = fixture();
  effort("Loose", { session: "Loose", session_id: "session:loose", orchestrator: "Orchestrator" });
  const shown = await inspect("Loose");
  assert.equal(shown.project?.key, keyOf(atlas));
  assert.equal(shown.problem?.code, "already_assigned");
  const params = { effort: "Loose", session: "session:loose", revision: shown.revision };
  assert.equal(problem(await assign({ ...params, requestId: "inferred", project: keyOf(beacon) })), "already_assigned");
  rex([["session:loose", "Loose"]], null);
  assert.equal((await assign({ ...params, requestId: "offline", project: keyOf(beacon) })).phase, "failed", "an unread folder is not proof of no project");
  effort("Loose", { session: "Loose", session_id: "session:loose", project: { host: "local", root: "relative" } });
  assert.equal(problem(await assign({ ...params, requestId: "damaged", project: keyOf(beacon) })), "project_unusable");
  assert.equal(saved("Loose").project.root, "relative");
});

test("an interrupted request settles from the one atomic config write", async () => {
  const { atlas, beacon } = fixture();
  const params = await selection("Loose", atlas, "crash-1");
  const done = await assign(params);
  // The host saved the config and stopped before it saved the outcome.
  const interrupted = JSON.parse(readFileSync(receipt("crash-1"), "utf8"));
  assert.equal(interrupted.outcome.dispatched, true);
  delete interrupted.outcome.result;
  writeFileSync(receipt("crash-1"), JSON.stringify(interrupted));
  assert.deepEqual(await lookup("crash-1"), done);
  assert.deepEqual(await assign(params), done);

  // The host stopped between recording the intent and the config write: nothing was assigned and a new request may try.
  const { project: _project, _project_assignment: _mark, ...unassigned } = saved("Loose");
  effort("Loose", unassigned);
  writeFileSync(receipt("crash-1"), JSON.stringify(interrupted));
  const lost = await lookup("crash-1");
  assert.equal(lost.phase, "failed");
  if (lost.phase === "failed") assert.match(lost.message, /changed nothing/);
  assert.equal(saved("Loose").project, undefined, "a lookup never repeats the write");
  assert.equal((await assign({ ...params, requestId: "crash-2", project: keyOf(beacon) })).phase, "complete");
  assert.equal((await lookup("crash-1")).phase, "uncertain", "another request's assignment is not this one's");

  effort("Loose", unassigned);
  await assert.rejects(assignEffortProject({ ...params, host: "local" }, () => { throw Error("journal unavailable"); }), /journal unavailable/);
  assert.deepEqual(saved("Loose"), unassigned, "no assignment without its durable intent");
});

test("a cancelled request waiting for the projects lock writes nothing", async () => {
  const { atlas } = fixture();
  const params = await selection("Loose", atlas, "cancel-1");
  const release = (await acquireLock(join(scratch, "config", "projects.lock")))!;
  const stop = new AbortController();
  const waiting = runWorkflowOperation("effort.project.assign", { host: "local", ...params }, stop.signal) as Promise<ProvisioningReceipt>;
  // The receipt exists once the request is past admission, so it is now waiting for the held lock.
  for (let i = 0; i < 100 && !existsSync(receipt("cancel-1")); i++) await delay(10);
  assert.ok(existsSync(receipt("cancel-1")));
  stop.abort();
  assert.equal((await waiting).phase, "failed");
  release();
  assert.equal(saved("Loose").project, undefined);
});

test("a saved project is offered by its own name, and held settings are named before they join it", async () => {
  const { atlas } = fixture();
  projectConfigUpdate(loadConfig("Atlas"), { name: "Atlas project" });
  effort("Loose", { ...saved("Loose"), burst: { default: "ui", profiles: { ui: { level: "high" } }, nudges: false } });
  const shown = await inspect("Loose");
  assert.deepEqual(shown.settings, ["burst.default", "burst.profiles.ui.level"]);
  assert.equal(shown.projects[0]!.name, "Atlas project");
  const result = await assign(await selection("Loose", atlas, "named-1"));
  assert.equal(result.phase, "complete", JSON.stringify(result));
  if (result.phase === "complete") assert.equal(result.effort.project!.name, "Atlas project");
  assert.equal(projectConfig(loadConfig("Atlas")).burst.default, "ui");
  assert.deepEqual(saved("Loose").burst, { default: "ui", profiles: { ui: { level: "high" } }, nudges: false });
});
