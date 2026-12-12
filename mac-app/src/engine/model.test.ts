import { mock as credentialMock } from "node:test";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bag } from "./core.ts";

const scratch = mkdtempSync(join(tmpdir(), "effort-model-test-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
delete process.env.LINEAR_API_KEY;
// Imported only now: a static import would read the state directory before it is set above, and sweep's PR cache
// would be the real one (~/.local/state/rex-effort/.pr-cache).
const { linearCredential } = await import("../node/linearCredential.ts");
credentialMock.method(linearCredential, "read", async () => process.env.LINEAR_API_KEY);
const { defaults, loadState, updateState, stateDir } = await import("./core.ts");
assert.equal(stateDir, join(scratch, "state"));
const { collect, home, roles, patchBlocks, signals, triage, handoff, handoffText, inbox, summary } = await import("./model.ts");
const { closeEffort, archived, sweep, sweepable } = await import("./upkeep.ts");
const cfg: Bag = {
  ...defaults,
  name: "fixture",
  session: "fixture",
  state: join(scratch, "state/fixture/state.json"),
  archive: join(scratch, "archive"),
  tickets_dir: join(scratch, "tickets"),
  tickets: ["DEV-1"],
  orchestrator: "Lead",
};
const base: Bag = {
  role: "agent",
  placed: true,
  state: "idle",
  wlabel: null,
  app: "claude-code",
  cwd: "",
  screen: "",
  screen_done: "",
  screen_ask: "",
  done: "",
  question: "",
  now: "looking",
  since: "2026-02-01T01:00:00Z",
  folder: "",
};
const blocks = (): Bag[] => [
  { ...base, id: "agent-1", name: "DEV-2" },
  { ...base, id: "orch-1", name: "Lead" },
];
const pr = (over: Bag = {}): Bag => ({
  repo: "owner/test",
  n: 5,
  url: "https://github.com/owner/test/pull/5",
  title: "first",
  state: "OPEN",
  draft: false,
  closed: null,
  branch: "feature",
  head: "1".repeat(40),
  updated: "2026-12-09T01:00:00Z",
  ci: "SUCCESS",
  review: "APPROVED",
  tickets: ["DEV-2"],
  rec: null,
  ...over,
});
before(() => {
  mkdirSync(cfg.tickets_dir, { recursive: true });
  writeFileSync(join(cfg.tickets_dir, "parent.md"), "# DEV-1 — Parent");
  writeFileSync(join(cfg.tickets_dir, "child.md"), "# DEV-2 — Child\nParent: DEV-1\n");
});
after(() => rmSync(scratch, { recursive: true, force: true }));

test("board links PRs and tickets to their effort, recomputing signals on Rex events without another fetch", async () => {
  const rows = [pr(), pr({ n: 6, url: "other", draft: true, tickets: ["OTHER-123"] })];
  let fetches = 0;
  const d = await collect(cfg, {
    sid: "session:fixture",
    blocks: blocks(),
    engine: null,
    prs: () => {
      fetches++;
      return rows;
    },
  });
  const h = await home(cfg, d);
  assert.equal(h.orchestrator, "orch-1");
  assert.equal(h.prs[0].block, "agent-1");
  assert.deepEqual(
    h.inbox.map((r: Bag) => r.kind),
    ["merge"],
  );
  assert.deepEqual(
    h.tickets.map((r: Bag) => [r.id, r.parent, r.state]),
    [
      ["DEV-1", null, ""],
      ["DEV-2", "DEV-1", "review"],
    ],
  );
  assert.equal(h.prs[1].via, null);
  assert.deepEqual(h.prs.map((p: Bag) => p.draft), [false, true]);
  assert.equal(h.blocks.find((b: Bag) => b.id === "agent-1")?.prs[0]?.draft, false);
  assert.equal(rows[0].block, undefined);
  const fresh = blocks();
  fresh[0].screen_ask = "Can I proceed?";
  patchBlocks(cfg, d, fresh);
  assert.equal(d.asks[0].question, "Can I proceed?");
  assert.equal(d.prs[0].block, fresh[0]);
  assert.equal(fetches, 1);
});
test("a command signal survives idle, then a send or a return to work consumes it", () => {
  const item = { by: "agent-1", action: "ask", at: "2026-01-01T00:00:00Z", text: "Choose a path" };
  const b = blocks()[0],
    st = loadState(cfg);
  signals(cfg, [b], st, false, [item]);
  assert.equal(b.ask, item.text);
  st.answered[b.id] = item.at;
  assert.deepEqual(triage(cfg, [b], st)[0], []);
  signals(cfg, [b], st, false, [item, { action: "send", block: b.id }]);
  assert.equal(b.ask, "");
  assert.equal(b.question, "");
  st.waited[b.id] = { at: item.at };
  signals(cfg, [{ ...b, state: "working" }], st, true, [item]);
  assert.equal(loadState(cfg).waited[b.id].over, true);
});
test("offline close previews preserve records, apply files dead bursts and final handoff stays readable", async () => {
  updateState(cfg, (st) => {
    st.spawned.missing = { name: "Old", task: "keep", branch: "topic", at: "2025-01-01T00:00:00Z" };
    st.transcripts.missing = { transcript_path: "/logs/old.jsonl", kind: "codex" };
  });
  const before = readFileSync(cfg.state, "utf8");
  const d = { sid: null, blocks: [] };
  const lines = await closeEffort(cfg, d, true);
  assert.ok(lines.includes("would file 1 burst whose block is already gone: Old"));
  assert.equal(readFileSync(cfg.state, "utf8"), before);
  await handoffText(cfg, { blocks: [], prs: [], asks: [] });
  await closeEffort(cfg, d, false);
  assert.equal(archived(cfg)[0].transcript, "/logs/old.jsonl");
  const saved = await handoff(cfg, false);
  assert.equal(saved.final, true);
  assert.match(saved.text, /# Handoff: fixture/);
  assert.match(saved.text, /implementation, investigation, reviews and fixes/);
  assert.match(saved.text, /recover or reassign/);
});
test("archive flags unchecked live jj edits and sweep leaves the surrounding Git checkout alone", async () => {
  const root = join(scratch, "outer"), inner = join(root, "workspace");
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(inner, ".jj/repo"), { recursive: true });
  const fixture = { ...cfg, state: join(scratch, "jj/state.json") };
  mkdirSync(join(inner, "sub"));
  const lead = { id: "lead", role: "orchestrator", name: "Lead", cwd: join(inner, "sub") };
  const preview = await closeEffort(fixture, { sid: "isolated", blocks: [lead] });
  assert.ok(preview.some(line => line.includes("Live changes unchecked in jj workspace Lead")));
  updateState(fixture, (st) => { st.spawned.worker = { name: "jj worker", dir: inner }; });
  const board = { sid: null, retire: [], blocks: [{ id: "worker", name: "jj worker", cwd: inner }] };
  const shared = await closeEffort(fixture, { ...board, blocks: [lead, ...board.blocks] });
  assert.equal(shared.filter(line => line.includes("Live changes unchecked in jj workspace")).length, 1);
  assert.deepEqual(await sweep(fixture, board, false), []);
});

test("sweep keeps a pinned checkout, named by a folder inside it: detached at the base, its merged branch deleted", async () => {
  const { execFileSync } = await import("node:child_process");
  const { chmodSync, existsSync, realpathSync } = await import("node:fs");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sweep-pin-"))),
    repo = join(tmp, "app"), pin = join(tmp, "pin"), bin = join(tmp, "bin");
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const env = { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL };
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(tmp, "origin.git")]);
    execFileSync("git", ["clone", "-q", join(tmp, "origin.git"), repo], { stdio: "pipe" });
    git(repo, "commit", "--allow-empty", "-qm", "one");
    git(repo, "push", "-q", "origin", "HEAD:main");
    git(repo, "worktree", "add", "-q", "-b", "feat", pin);
    mkdirSync(join(pin, "pkg"));
    const tip = git(pin, "rev-parse", "HEAD");
    // GitHub's own name for the repository, never reached: sweep's fetch fails at once and is reported.
    git(repo, "remote", "set-url", "origin", "https://github.com/owner/r.git");
    process.env.GIT_ALLOW_PROTOCOL = "file";
    mkdirSync(bin);
    const node = { id: "P1", number: 7, url: "https://github.com/owner/r/pull/7", title: "feat", headRefName: "feat", state: "MERGED", isDraft: false, closedAt: null, updatedAt: "2026-12-09T01:00:00Z", headRefOid: tip, repository: { nameWithOwner: "owner/r" } };
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const open=process.argv.some(a=>a.startsWith('query=')&&a.includes('reviewDecision'))
console.log(JSON.stringify([{data:{search:{nodes:open?[]:[${JSON.stringify(node)}]}}}]))`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    process.env.PATH = bin + ":" + env.PATH;
    const fixture = { ...cfg, state: join(scratch, "sweep-pin/state.json"), burst: { checkout_policy: { pinned: [join(pin, "pkg")] } } };
    const got: Bag = {};
    await sweep(fixture, { sid: null, retire: [], blocks: [{ id: "lead", name: "Lead", cwd: repo }] }, false, new Set(), got);
    assert.deepEqual(got.removed, []);
    assert.match(got.kept[0].reason, /^pinned: detach it at the base and delete branch feat \(#7 merged\)/);
    assert.ok(existsSync(pin));
    assert.equal(git(pin, "branch", "--show-current"), "");
    assert.equal(git(pin, "rev-parse", "HEAD"), tip);
    assert.throws(() => git(repo, "show-ref", "-q", "--verify", "refs/heads/feat"));
  } finally {
    Object.assign(process.env, env);
    if (env.GIT_ALLOW_PROTOCOL === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("sweep protects checked-out blocks, dirty worktrees, and unpublished commits", () => {
  assert.match(sweepable(true, "", ["busy", "busy"])!, /^busy still works/);
  assert.match(sweepable(true, "?? a", [])!, /uncommitted/);
  assert.match(sweepable(false, "", [])!, /not in the merged PR/);
  assert.equal(sweepable(true, "", []), null);
});

test("portfolio activity projects working and completion candidates from collected blocks", () => {
  const lead = { ...base, id: "lead", name: "Lead", role: "orchestrator", state: "working" };
  const burst = { ...base, id: "nested", name: "Check", spawn: { profile: "ui", parent: "idle" } };
  const done = { ...burst, id: "reported", done: "Ready" };
  const d = { asks: [], merge: [], done: [done], agent_blocks: [lead],
    blocks: [lead, burst, done, { ...burst, id: "finished", state: "done" },
      { ...burst, id: "manual", state: "working", spawn: {} }, { ...lead, id: "shell", role: "shell" }] };
  assert.deepEqual(summary(cfg, true, d).activity, [
    { id: "lead", name: "Lead", role: "orchestrator", state: "working", profile: null, since: base.since },
    { id: "reported", name: "Check", role: "agent", state: "idle", profile: "ui", since: base.since },
    { id: "finished", name: "Check", role: "agent", state: "done", profile: "ui", since: base.since },
  ]);
  assert.equal(summary(cfg, true).activity, null);
});

test("a timestamped DONE report remains in the inbox without raising needs_you", () => {
  const d = { asks: [], done: [{ id: "b", name: "burst", done: "Ready", signal: { at: base.since } }], merge: [], blocks: [], agent_blocks: [] };
  assert.equal(inbox(d)[0]?.at, base.since);
  const s = summary(cfg, true, d);
  assert.equal(s.needs_you, 0);
  assert.equal(s.inbox[0].text, "Ready");
});

test("a screen completion keeps its generation across read-only refreshes and recording", () => {
  const fixture = { ...cfg, state: join(scratch, "screen-done/state.json") };
  const report = (text: string, write = false, since: string | null = null) => {
    const b = { ...blocks()[0], screen_done: text, since };
    signals(fixture, [b], loadState(fixture), write);
    return inbox({ asks: [], done: [b], merge: [] })[0];
  };
  const first = report("Ready");
  assert.ok(first.generation);
  assert.equal(report("Ready", false, base.since).generation, first.generation);
  assert.equal(report("Ready", true).generation, first.generation);
  assert.equal(report("Ready").generation, first.generation);
  const next = report("Revised", true);
  assert.notEqual(next.generation, first.generation);
  assert.notEqual(report("Ready").generation, first.generation);
});

test("notification generations follow question signals and PR revisions, with conservative legacy fallback", () => {
  const ask = { id: "a", name: "burst", question: "Which port?", since: base.since, signal: { action: "ask", at: "signal-1" } };
  const d = { asks: [ask], merge: [pr()], done: [] };
  const generations = () => inbox(d).map((item) => item.generation);
  const revision = (head: string, updated = d.merge[0].updated) => JSON.stringify([head.repeat(40), updated]);
  assert.deepEqual(generations(), [revision("1"), "signal-1"]);
  ask.signal.at = "signal-2";
  d.merge[0].head = "2".repeat(40);
  assert.deepEqual(generations(), [revision("2"), "signal-2"]);
  d.merge[0].updated = "2026-12-09T02:00:00Z"; // A reopened or changed PR can keep the same head SHA.
  assert.equal(generations()[0], revision("2"));
  ask.signal.action = "done"; // A stale completion signal is not the new status question's identity.
  assert.deepEqual(generations(), [revision("2"), base.since]);
  delete d.merge[0].updated;
  assert.equal(generations()[0], undefined);
  assert.equal(inbox({ asks: [{ id: "a", name: "old", question: "Legacy" }], merge: [], done: [] })[0].generation, undefined);
});

test("handoff uses the effort's configured orchestrator guidance", async () => {
  const text = await handoffText({ ...cfg, burst: { texts: { orchestrator: "Custom coordinator guidance." } } },
    { blocks: [], prs: [], asks: [] });
  assert.match(text, /Custom coordinator guidance/);
  assert.doesNotMatch(text, /Delegate substantive/);
});

test("a missing project lead keeps its own recorded conversation accessible through the archive", () => {
  const lead = { ...cfg, state: join(scratch, "missing-lead.json"), project_lead: "project" };
  const transcript = join(scratch, "lead.jsonl");
  writeFileSync(transcript, "");
  const data = JSON.stringify({
    project_lead: { session: "session:original", block: "block:lead" },
    transcripts: {
      "block:lead": { transcript_path: transcript, kind: "codex", previous: [{ session_id: "previous" }] },
      "block:sibling": { transcript_path: "/sibling.jsonl" },
    },
  });
  writeFileSync(lead.state, data);
  assert.deepEqual(archived(lead), []); // An unavailable Rex inventory cannot establish absence.
  const rows = archived(lead, new Set(["block:sibling"]));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.id, rows[0]!.role, rows[0]!.transcript, rows[0]!.kind],
    ["block:lead", "orchestrator", transcript, "codex"]);
  assert.deepEqual(rows[0]!.previous, [{ session_id: "previous" }]);
  assert.equal(readFileSync(lead.state, "utf8"), data);
});

test("an explicitly archived legacy lead recorded as a service opens its verified chat", () => {
  const lead = { ...cfg, state: join(scratch, "old-service-lead.json"), project_lead: "project" };
  const row = { name: cfg.orchestrator, role: "service", transcript: "/logs/lead.jsonl", kind: "codex" };
  const data = JSON.stringify({
    transcripts: { "block:lead": { session_id: "thread", transcript_path: row.transcript } },
    archived: { "block:lead": row, "block:service": { ...row, name: "Build" } },
  });
  writeFileSync(lead.state, data);
  const rows = archived(lead);
  assert.equal(rows.find(b => b.id === "block:lead")?.role, "orchestrator");
  assert.equal(rows.find(b => b.id === "block:service")?.role, "service");
  assert.equal(readFileSync(lead.state, "utf8"), data);
});

test("portfolio emits real ownership without promoting ordinary efforts", () => {
  const d = { asks: [], done: [], merge: [], blocks: [{ role: "orchestrator", cwd: scratch }], agent_blocks: [] };
  const member = summary(cfg, true, d);
  assert.equal(member.projectName, scratch.split("/").at(-1));
  assert.equal(member.isProjectLead, false);
  const lead = { ...cfg, project: { host: "local", root: scratch }, project_lead: member.projectKey };
  assert.equal(summary(lead, false).projectKey, member.projectKey);
  assert.equal(summary(lead, false).isProjectLead, true);
  assert.equal(summary(cfg, false).projectKey, undefined);
});

test("dedicated lead handoffs keep the configured project role and context", async () => {
  const text = await handoffText({ ...cfg, project_lead: "owned", project: { host: "local", root: scratch },
    burst: { texts: { project_lead: "Lead {project} from {checkout}." } } }, { blocks: [], prs: [], asks: [] });
  assert.ok(text.includes(`Lead ${scratch} from ${scratch}.`));
  assert.doesNotMatch(text, /Delegate substantive|\{project\}|\{checkout\}/);
});

test("Board CLI projection includes mapped Linear project issues without excluding unmatched teams", async (t) => {
  const old = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = "fixture-board-project";
  const projectCfg = {...cfg,project:{host:"local",root:scratch}};
  const {projectConfigUpdate} = await import("./projectConfig.ts");
  projectConfigUpdate(projectCfg,{
    linear_projects:'[{"id":"board-project-uuid"}]',
    folders:JSON.stringify([{path:scratch,prefixes:["ABC"]}]),
  });
  const requested: string[] = [];
  t.mock.method(globalThis,"fetch",async (_: string | URL, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    if (!request.variables) return Response.json({data:{}});
    requested.push(request.variables.id);
    return Response.json({data:{project:{issues:{nodes:[
      {identifier:"ABC-10",title:"Suggested folder",team:{key:"ABC"},state:{name:"Todo"}},
      {identifier:"OTHER-11",title:"Unmatched is retained",team:{key:"OTHER"},state:{name:"Todo"}},
    ],pageInfo:{hasNextPage:false}}}}});
  });
  try {
    const d = await collect(projectCfg,{sid:"session:fixture",blocks:blocks(),engine:null,prs:()=>[]});
    const result = await home(projectCfg,d);
    assert.deepEqual(requested,["board-project-uuid"]);
    assert.deepEqual(result.tickets.find((ticket: Bag) => ticket.id === "ABC-10").context_folders,[scratch]);
    assert.deepEqual(result.tickets.find((ticket: Bag) => ticket.id === "OTHER-11").context_folders,[]);
  } finally {
    if (old === undefined) delete process.env.LINEAR_API_KEY; else process.env.LINEAR_API_KEY = old;
  }
});

test("the restored Team Lead check belongs only to its recorded unadopted Codex block", () => {
  const project = { ...cfg, project_lead: true };
  const row = (id: string, label: string): Bag => ({ ...base, app: "", proc: "codex", id, name: "Lead", label, folder: "services" });
  const rows = [row("original", "Lead"), row("sibling", "Worker/Lead")];
  const record = { kind: "codex", session_id: "thread", transcript_path: "/fixture/rollout.jsonl" };
  const state = { transcripts: { original: record, sibling: record }, spawned: {}, archived: {} };
  const checks = (st: Bag, bl: Bag[] = rows, config: Bag = project) =>
    roles(config, bl, st).filter(b => b.needsLeadCheck).map(b => b.id);
  assert.deepEqual(checks(state), ["original"]);
  assert.equal(rows[0]!.role, "service");
  assert.deepEqual(checks(state, [row("original", "Lead"), row("sibling", "Lead")]), []);
  assert.deepEqual(checks({ ...state, archived: { original: {} } }), []);
  assert.deepEqual(checks({ ...state, spawned: { original: {} } }), []);
  assert.deepEqual(checks({ ...state, project_lead: { block: "sibling" } }), []);
  assert.deepEqual(checks(state, rows, cfg), []);
});

test("legacy Team Lead recovery survives a running sibling with the same short name", async () => {
  const project = {
    ...cfg, orchestrator: "Orchestrator", project: { host: "local", root: scratch },
    project_lead: JSON.stringify(["local", scratch]), state: join(scratch, "legacy-lead.json"),
  };
  const original = { ...base, id: "block:original", name: "Orchestrator", label: "Orchestrator", app: "", proc: "codex" };
  const sibling = { ...base, id: "block:sibling", name: "Orchestrator", label: "Worker/Orchestrator", app: "codex" };
  const rollout = join(scratch, "original.jsonl");
  updateState(project, st => {
    st.transcripts[original.id] = { kind: "codex", session_id: "original-thread", transcript_path: rollout };
  });
  const model = await collect(project, {
    sid: "session:legacy", blocks: [sibling, original], engine: null, prs: () => [],
  });
  const board = await home(project, model);
  assert.equal(board.orchestrator, null);
  const [worker, lead] = board.blocks;
  assert.equal(worker.role, "agent");
  assert.ok(!worker.needsLeadCheck);
  assert.equal(lead.id, original.id);
  assert.equal(lead.role, "service");
  assert.equal(lead.needsLeadCheck, true);
  assert.equal(lead.transcript, rollout);

  // An ordinary effort can configure the short name. A saved binding takes precedence over any label.
  assert.equal(roles({ ...project, project_lead: null }, [{ ...sibling }])[0]!.role, "orchestrator");
  const bound = { project_lead: { session: "session:legacy", block: sibling.id } };
  assert.equal(roles(project, [{ ...sibling }], bound)[0]!.role, "orchestrator");
  assert.equal(roles(project, [{ ...original, app: "codex" }])[0]!.role, "orchestrator");
});
