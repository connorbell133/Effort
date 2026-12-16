import assert from "node:assert/strict";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { fileURLToPath } from "node:url";
import { serveLink } from "../../../../engine/node/src/node/engineClient.ts";
import { flushTelemetry, initializeTelemetry, traceOperation } from "../../../../engine/node/src/node/telemetry.ts";
import { applyBoardPatch, type BoardObservation } from "../../../../engine/node/src/shared/boardRevisions.ts";
import type { EngineUpdate } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { board } from "../../../../engine/node/src/shared/fixtures.ts";
import { test } from "node:test";
import { Link, patches, plist, ServiceModel } from "../../../../engine/node/src/engine/serve.ts";
import { dueDetach, dueNotices, dueNudges } from "../../../../engine/node/src/engine/acting.ts";
import { history, recorderCell, recorderConf, requestProof } from "../../../../engine/node/src/engine/recorder.ts";

test("board patches identify the changed block, suppress time-only updates, replace a changed block list", () => {
  const home = { at: "t1", blocks: [{ id: "b", state: "idle" }], prs: [] };
  assert.deepEqual(patches("E", home, { ...home, at: "t2" }), []);
  assert.deepEqual(patches("E", home, { ...home, blocks: [{ id: "b", state: "working" }] }), [
    { effort: "E", block: "b", fields: { state: "working" } },
  ]);
  const next = { ...home, blocks: [] };
  assert.deepEqual(patches("E", home, next), [{ effort: "E", home: next }]);
});

test("Board publication versions each delta, quiet observation, close, and reopen within one service run", () => {
  const events: EngineUpdate[] = [];
  const link = new Link(() => {}, () => {});
  const model = new ServiceModel(link, (event) => events.push(event));
  const live = { ...board("Demo"), at: "2026-01-01T00:00:00Z", queue: [] };
  const first = model.publishBoard(live);
  assert.equal(first.revision?.sequence, 1);
  assert.deepEqual(events.shift(), { patch: { effort: "Demo", home: first, revision: first.revision } });
  let observed: BoardObservation = { home: first, retiredEpochs: [] };

  const next = { ...live, at: "2026-01-01T00:00:01Z", blocks: [{ ...live.blocks[0]!, task: "Investigate" }], prs: [] };
  const updated = model.publishBoard(next);
  assert.deepEqual(events.map((e) => "patch" in e && "effort" in e.patch && e.patch.revision?.sequence), [2, 3, 4]);
  for (const e of events.splice(0)) if ("patch" in e) observed = applyBoardPatch(observed, e.patch)!;
  assert.deepEqual(observed.home, updated);

  const quiet = model.publishBoard({ ...next, at: "2026-01-01T00:00:02Z" });
  assert.deepEqual(events.shift(), { patch: { effort: "Demo", fields: { at: quiet.at }, revision: quiet.revision } });
  model.publishBoard({ ...next, at: quiet.at });
  assert.deepEqual(events, []);

  const { queue: _queue, ...closedHome } = next;
  const closed = model.publishBoard({ ...closedHome, orchestrator: null, blocks: [], at: "2026-01-01T00:00:03Z" });
  assert.deepEqual(events.shift(), { patch: { effort: "Demo", home: closed, revision: closed.revision } });
  const reopened = model.publishBoard({ ...live, at: "2026-01-01T00:00:04Z" });
  assert.equal(reopened.revision?.sequence, 7);
  assert.equal(reopened.revision?.epoch, first.revision?.epoch);
  assert.equal(reopened.revision?.host, "local");
  const newModel = new ServiceModel(link, () => {});
  const restart = newModel.publishBoard(live);
  assert.equal(restart.revision?.sequence, 1);
  assert.notEqual(restart.revision?.epoch, first.revision?.epoch);
});

test("serve plist preserves executable and path arguments containing spaces and XML characters", () => {
  const xml = plist(["/some &/rex-effort", "serve", "--daemon"], "/x:/y", "/w", "/log");
  assert.match(xml, /<string>\/some &amp;\/rex-effort<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(xml, /<key>Label<\/key><string>com\.rex-effort\.serve<\/string>/);
});

test("the HTTP bridge has its own launchd agent beside the engine's", () => {
  const xml = plist(["/node", "/x/rex-effort", "serve", "--http"], "/x:/y", "/w", "/log", false, "com.rex-effort.bridge");
  assert.match(xml, /<key>Label<\/key><string>com\.rex-effort\.bridge<\/string>/);
  assert.match(xml, /<string>serve<\/string><string>--http<\/string>/);
});

test("a claimed nudge, pending CI or an ask suppresses another nudge; an identical new signal still notifies", () => {
  const b = {
    id: "block:b",
    role: "agent",
    state: "idle",
    name: "test",
    since: "2026-01-01T00:00:00Z",
    left: [["green", "CI"]],
    spawn: {},
    prs: [{ ci: "FAILURE", n: 3 }],
  };
  const cfg = { nudge_after: 1, nudge_max: 2, done_marker: "DONE:" };
  const conf = {
    texts: { nudge: "{left}. {next}", next: "do {check}", notice_done: "{name}: {what}" },
    nudges: { green: "fix {n}" },
  };
  assert.equal(dueNudges(cfg, [b], { nudged: {} }, conf, Date.parse(b.since) + 2000)[0]?.[1], "CI. fix 3");
  for (const changes of [{ question: "why?" }, { prs: [{ ci: "PENDING" }] }]) {
    assert.deepEqual(dueNudges(cfg, [{ ...b, ...changes }], { nudged: {} }, conf), []);
  }
  assert.deepEqual(dueNudges(cfg, [b], { nudged: { "block:b": { n: 1, at: b.since } } }, conf), []);
  const a = { ...b, signal: { at: "new", action: "done", text: "report" }, done: "report" };
  assert.deepEqual(dueNotices([a], { pushed: { "DONE:block:b": "old" } }, conf.texts), [
    ["DONE:block:b", "new", "test: report"],
  ]);
});

test("no nudge while the block works, before it has idled nudge_after, or once its nudges are used up", () => {
  const since = "2026-01-01T00:00:00Z",
    later = Date.parse(since) + 120_000;
  const b = { id: "block:b", role: "agent", state: "idle", name: "b", since, left: [["pr", "no PR"]], spawn: {}, prs: [] };
  const cfg = { nudge_after: 60, nudge_max: 3, done_marker: "DONE:" };
  const conf = { texts: { nudge: "{left}. {next}", next: "do {check}" }, nudges: {} };
  assert.equal(dueNudges(cfg, [b], { nudged: {} }, conf, later)[0]?.[1], "no PR. do pr");
  assert.deepEqual(dueNudges(cfg, [{ ...b, state: "working" }], { nudged: {} }, conf, later), []);
  assert.deepEqual(dueNudges(cfg, [b], { nudged: {} }, conf, Date.parse(since) + 30_000), []);
  assert.deepEqual(dueNudges(cfg, [b], { nudged: { "block:b": { n: 3, at: "0" } } }, conf, later), []);
});

test("detach seeds existing blocks; a new block gets one chance after it starts its harness", () => {
  const memo = { known: null, first: new Map<string, number>() };
  const one = { id: "one", name: "a", placed: true, wlabel: "w", role: "agent", spawn: { name: "a" } };
  assert.deepEqual(dueDetach({}, [one], memo), []);
  const two = { ...one, id: "two", role: "shell" };
  assert.deepEqual(dueDetach({}, [one, two], memo), []);
  two.role = "agent";
  assert.deepEqual(dueDetach({}, [one, two], memo), [two]);
  assert.deepEqual(dueDetach({}, [one, two], memo), []);
});

test("detach leaves agents and servers Effort did not start where they are", () => {
  const memo = { known: null, first: new Map<string, number>() };
  dueDetach({}, [], memo);
  const handStarted = { id: "hand", name: "claude", placed: true, wlabel: "w", role: "agent", spawn: {} };
  const server = { id: "dev", name: "pnpm dev", placed: true, wlabel: "w", role: "service" };
  assert.deepEqual(dueDetach({}, [handStarted, server], memo), []);
  assert.deepEqual(dueDetach({}, [handStarted, server], memo), []);
  // A burst is recorded once it settles: the same block is detached on a later pass inside the window.
  const burst = { id: "burst", name: "LIB-1", placed: true, wlabel: "w", role: "agent", spawn: {} as Bag };
  assert.deepEqual(dueDetach({}, [burst], memo), []);
  burst.spawn = { name: "LIB-1" };
  assert.deepEqual(dueDetach({}, [burst], memo), [burst]);
});

test("recorder marks a retake once per SHA and recovers completed recordings from scrollback", () => {
  const rc = recorderConf({ recorder: { auto: true }, proof_marker: "proof" })!;
  const pr = { n: 11, repo: "a/b", head: "def", worktree: "/wt", tickets: ["AB-4"], rec: { sha: "abc", url: "url" } };
  const st = { requested: {} };
  assert.deepEqual(recorderCell(rc, pr, st, [], ["file"]), ["stale: 1 file", true]);
  const msg = requestProof(rc, pr, { id: "b", name: "Rec" }, st, true);
  assert.match(msg, /^RECORD #11 \/wt AB-4 \(retake:/);
  assert.deepEqual(st.requested, {});
  assert.deepEqual(
    history(rc, [{ id: "b", name: "Rec" }], () => "› RECORD #11 /wt AB-4\nRECORDED #11 https://rec\n", [pr]),
    [["11", "AB-4", "recorded", "Rec", "https://rec"]],
  );
});

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { loadState, tryAcquireLock, updateState, workLockPath, type Bag } from "../../../../engine/node/src/engine/core.ts";
import { boardRows, checkoutRows } from "../../../../engine/node/src/engine/boardTui.ts";

test("the terminal Board keeps merge, ask and done rows actionable and filters older PRs", () => {
  const p = { repo: "a/b", n: 1, tickets: [], state: "OPEN", recent: true },
    b = { id: "b", name: "worker", role: "agent", state: "done", folder: "Agents" };
  const d = {
    merge: [p],
    asks: [{ ...b, question: "Ready?" }],
    done: [{ ...b, done: "a report" }],
    blocks: [b, { ...b, role: "cockpit" }],
    progress: [],
    prs: [p, { ...p, n: 2, recent: false }],
  };
  assert.deepEqual(
    boardRows(d, "Inbox").map((r) => r.kind),
    ["pr", "ask", "done"],
  );
  assert.deepEqual(
    boardRows(d, "Status").map((r) => r.key),
    ["b", "a/b#1"],
  );
  assert.deepEqual(
    boardRows(d, "Status", true).map((r) => r.key),
    ["b", "a/b#1", "a/b#2"],
  );
});

test("the terminal Board's Checkouts page: lanes, an agent row under each to jump to, finished lanes folded", () => {
  const co = (path: string, over: Bag = {}) => ({ path, main: "/r", kind: path === "/r" ? "main" : "worktree", branch: null, head: null, base: null,
    base_commit: null, parent: null, made_by: null, writer: null, helpers: [], writers: 0, blocks: [], changes: 0, pr: null, orphan: false, missing: false, ...over });
  const w = { id: "b:w", name: "worker", role: "agent", state: "working" };
  const d = {
    session: "fx",
    checkouts: [co("/r", { branch: "main" }), co("/w/a", { branch: "a", base: "main", made_by: "worker", writer: "worker", writers: 1, blocks: ["b:w"] }),
      co("/w/old", { branch: "old", pr: { repo: "o/r", n: 2, state: "merged", url: "u2" } })],
    blocks: [w], prs: [], asks: [], merge: [],
  };
  const rows = checkoutRows(d);
  assert.deepEqual(rows.map((r) => r.kind), ["checkout", "checkout", "block", "fold"]);
  assert.equal(rows[2]!.obj, w);
  assert.match(rows[2]!.text, /● worker working/);
  assert.equal(rows[2]!.text, "│      ● worker working"); // the main checkout's line carries on to the fold below
  assert.deepEqual(checkoutRows(d, new Set(["local:/r"])).map((r) => r.kind), ["checkout", "checkout", "block", "checkout", "fold"]);
});

function fixture() {
  const dir = mkdtempSync("/tmp/rex-ts-serve-");
  const env = { HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_HOME: dir, PATH: dir + ":/usr/bin:/bin:/usr/sbin:/sbin" };
  mkdirSync(join(dir, "efforts"));
  return { dir, env };
}
function runner(env: NodeJS.ProcessEnv, ...args: string[]) {
  const entry = new URL("../../../../engine/node/src/engine/serve.ts", import.meta.url).href;
  const source =
    "import {serveCommand} from " +
    JSON.stringify(entry) +
    "; try {await serveCommand(" +
    JSON.stringify(args) +
    ")} catch(e){console.error(e.message);process.exitCode=e.exitCode || 1}";
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { env });
  let errors = "",
    out = "";
  child.stderr.setEncoding("utf8").on("data", (s) => {
    errors += s;
  });
  child.stdout.setEncoding("utf8").on("data", (s) => {
    out += s;
  });
  const exited = once(child, "exit");
  return {
    child,
    exited,
    errors: () => errors,
    messages: (): Bag[] =>
      out
        .split("\n")
        .slice(0, -1)
        .map((s) => JSON.parse(s)),
  };
}
async function until<T>(get: () => T | undefined | false, details: () => string = () => "") {
  for (let i = 0; i < 300; i++) {
    const x = get();
    if (x) return x;
    await delay(25);
  }
  throw Error("Timed out waiting for fixture: " + details());
}

test("stdio and app relays reject a legacy socket without replacing or launching an engine", async (t) => {
  const { dir, env } = fixture();
  const server = createServer((s) => {
    s.write('{"link":"up"}\n');
    s.on("data", (b) => {
      const { id } = JSON.parse(String(b));
      s.write(JSON.stringify({ id, result: { link: true, engine: [] } }) + "\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(join(dir, "serve.sock"), resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  for (const args of [[], ["--connect"]]) {
    const p = runner(env, ...args);
    p.child.stdin.end();
    const [code] = await p.exited;
    assert.equal(code, 78, p.errors());
    assert.match(p.errors(), /legacy.*Restart/);
    assert.equal(existsSync(join(dir, "serve.lock")), false);
  }
});

function parseCompleteCallLog(log: string) {
  const lines = log.split("\n");
  // A poll can see a writer's trailing fragment before the newline arrives.
  lines.pop();
  return lines.map(line => JSON.parse(line));
}

test("Rex call-log polling waits for an unfinished row and rejects malformed complete rows", () => {
  const first = '["session","list"]\n';
  const pending = '["window","new"';
  assert.deepEqual(parseCompleteCallLog(first + pending), [["session", "list"]]);
  assert.deepEqual(parseCompleteCallLog(first + pending + "]\n"), [["session", "list"], ["window", "new"]]);
  assert.throws(() => parseCompleteCallLog(first + pending + "\n"), SyntaxError);
});

function fakeRex(dir: string) {
  writeFileSync(
    join(dir, "rex"),
    "#!" +
      process.execPath +
      "\n" +
      [
        'const fs=require("node:fs"), readline=require("node:readline");const a=process.argv.slice(2),dir=process.env.HOME;',
        'if(a[0]==="window"&&a[1]==="new"&&process.env.EFFORT_TEST_HOST_CANARY)fs.writeFileSync(dir+"/launch-inherited-host-canary","");',
        'const save=x=>fs.appendFileSync(dir+"/calls",JSON.stringify(x)+"\\n");save(a);',
        "const send=x=>console.log(JSON.stringify(x));",
        'const checkout=fs.existsSync(dir+"/checkout-root")?fs.readFileSync(dir+"/checkout-root","utf8"):"";',
        'if(checkout&&a[0]==="send")save({sendPid:process.ppid});',
        'const raw=(id,name,cwd)=>({block:{block_id:id,label:name,placement:"detached",creator_name:"com.superlogical.terminal"},status:{records:[{state:id==="block:c"&&fs.existsSync(dir+"/writer-working")?"working":"idle",app:"claude",updated_at:"2020-01-01T00:00:00Z"}]},screen:{content:""},process:{foreground:{cwd,name:"claude"}}});',
        'const blocks=[raw("block:c","Captain",checkout),raw("block:b","Worker",fs.existsSync(dir+"/checkout")?dir+"/checkout":"")];',
        'if(a.includes("--all")) {const {fifo}=JSON.parse(a.at(-1));',
        'readline.createInterface({input:fs.createReadStream(fifo)}).on("line",l=>{const q=JSON.parse(l);save(q);let result;',
        'if(q.method==="session.list")result={sessions:fs.existsSync(dir+"/session-closed")?[]:[{session_id:"session:1",label:"Fixture"}]};',
        'else if(q.op==="snap"&&q.args.name) {if(fs.existsSync(dir+"/drop-assisted-snap"))return;result={sid:"session:1"};}',
        'else if(q.op==="snap") {result={view:{windows:[]},blocks:q.args.only?blocks.filter(b=>b.block.block_id===q.args.only):blocks};if(fs.existsSync(dir+"/slow-board")){setTimeout(()=>send({id:q.id,result}),80);return;}}',
        'else if(q.op==="screen") {if(q.block==="block:private-invalid") {send({id:q.id,error:"private error message"});return;}result="screen:"+q.block;}',
        'else if(q.method==="emit") {send({event:"terminal.program_status_changed",session:"session:1",block:"block:b"});result={ok:true};}',
        'else if(q.method==="emit_close") {fs.writeFileSync(dir+"/session-closed","");send({event:"session_destroyed",session:"session:1"});result={ok:true};}',
        'else if(q.method==="emit_reopen") {fs.unlinkSync(dir+"/session-closed");send({event:"session_created",session:"session:1"});result={ok:true};}',
        "else result={};send({id:q.id,result});});}",
        'else if(a[0]==="do") {const args=JSON.parse(a.at(-1));send(args.sid?{view:{windows:[]},blocks}:{sid:"session:1",here:"session:1"});}',
        'else if(a[0]==="session"&&a[1]==="list")send({sessions:fs.existsSync(dir+"/session-closed")?[]:[{session_id:"session:1",label:"Fixture"}]});',
        'else if(a[0]==="window"&&a[1]==="new"&&fs.existsSync(dir+"/hold-create"))setTimeout(()=>send({block_ids:["block:created"]}),800);',
      ].join("\n"),
    { mode: 0o700 },
  );
}

test("connected dashboard reads match CLI output and burst preflight shares the fresh Rex link", async t => {
  const { dir, env } = fixture();
  const checkout = join(dir, "checkout-root-dir");
  mkdirSync(checkout);
  writeFileSync(join(dir, "checkout-root"), checkout);
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({
    session: "Fixture", orchestrator: "Captain", interval: 120, pr_poll_seconds: 120,
    burst: { profiles: { local: { agent: "opencode", place: "dir" } }, default: "local" },
  }));
  updateState({ state: join(dir, "Fixture", "state.json") }, st => {
    st.notes = ["legacy note", "2026-01-16 12:20 a dated note\nwith a second line"];
  });
  fakeRex(dir);
  const daemon = runner(env, "--daemon");
  const relay = serveLink({
    start: () => runner(env, "--connect").child, engine: "typescript", onEvent() {}, onState() {},
  });
  t.after(async () => {
    relay.stop();
    daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  relay.start();
  await until(relay.up, daemon.errors);
  assert.equal((await relay.requestEngine("board", { effort: "Fixture" })).name, "Fixture");

  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [entry, ...args], { env, encoding: "utf8" }));
  const paramsForEffort = { effort: "Fixture" };
  const params = { ...paramsForEffort, dir: checkout };
  const calls = () => parseCompleteCallLog(readFileSync(join(dir, "calls"), "utf8"));
  const before = calls().length;
  const hosted = await relay.requestEngine("burst.check", params);
  const preflight = calls().slice(before);
  assert.ok(preflight.some(call => call.op === "snap" && call.args?.name === "Fixture"));
  assert.ok(preflight.some(call => call.op === "snap" && call.args?.sid === "session:1"));
  assert.ok(!preflight.some(call => Array.isArray(call) && call[0] === "do"));
  assert.deepEqual(hosted, cli("-e", "Fixture", "burst", "--check", "--approved", "--from-orchestrator", "--dir", checkout));

  writeFileSync(join(dir, "drop-assisted-snap"), "");
  const lookupLost = calls().length;
  assert.deepEqual(await relay.requestEngine("burst.check", params, undefined, { timeoutMs: 6_000 }), hosted);
  assert.ok(calls().slice(lookupLost).some(call => Array.isArray(call) && call[0] === "do"));

  assert.deepEqual(await relay.requestEngine("profiles", paramsForEffort), cli("-e", "Fixture", "profiles", "--json"));
  assert.deepEqual(await relay.requestEngine("settings", paramsForEffort), cli("-e", "Fixture", "settings", "--json"));
  assert.deepEqual(await relay.requestEngine("settings.global", {}), cli("settings", "--global", "--json"));
  assert.deepEqual(await relay.requestEngine("project.config", paramsForEffort), cli("-e", "Fixture", "project-config", "--json"));
  assert.deepEqual(await relay.requestEngine("notes", paramsForEffort), cli("-e", "Fixture", "note", "--json"));
});

test("HTTP and CLI decide the same round once and queue starts recover safely across host restart", async (t) => {
  const { dir, env: fixtureEnv } = fixture();
  const env = { ...fixtureEnv, EFFORT_TEST_HOST_CANARY: "daemon-only" };
  fakeRex(dir);
  const state = { state: join(dir, "Fixture", "state.json") };
  writeFileSync(join(dir, "efforts", "Fixture.json"), JSON.stringify({
    session: "Fixture", orchestrator: "Captain",
    burst: { checkout_policy: { protected: [] },
      agents: { fixture: { cmd: "fake-harness", kind: "opencode" } },
      profiles: { fixture: { agent: "fixture", place: "dir" } }, default: "fixture" },
  }));
  const missing = join(dir, "missing-checkout");
  const queueRow = (name: string, fields: Bag = {}) => ({
    name, after: "block:b", after_name: "Worker", args: { prompt: "continue", approved: true },
    at: "2026-01-01T00:00:00Z", by: null, status: "queued", request_id: name.toLowerCase(), ...fields,
  });
  updateState(state, st => {
    st.spawned["block:b"] = { name: "Worker", dir: missing };
  });

  let daemon = runner(env, "--daemon");
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  const entry = new URL("../main/bridgeServer.ts", import.meta.url).href;
  const web = spawn(process.execPath, ["--input-type=module", "-e", `
    import {startBridge} from ${JSON.stringify(entry)};
    const app = startBridge(), server = app.listen(0);
    server.once("listening", () => console.log(server.address().port));
    process.once("SIGTERM", () => { app.stop(); server.close(() => process.exit()); });`], { env });
  const webDone = once(web, "exit");
  let stderr = "";
  web.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  t.after(async () => {
    if (web.exitCode === null) web.kill("SIGTERM");
    await webDone;
  });
  const port = String((await once(web.stdout, "data"))[0]).trim();
  const call = async (method: string, ...args: unknown[]) => {
    const response = await fetch(`http://127.0.0.1:${port}/bridge/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args),
    });
    return { status: response.status, result: await response.json() };
  };
  const entryPoint = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const cli = (...args: string[]) => {
    const child = spawn(process.execPath, [entryPoint, "-e", "Fixture", ...args], { env });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { out += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { err += chunk; });
    return once(child, "close").then(([code]) => ({ code, out: out.trim(), err: err.trim() }));
  };

  async function readyBoard(): Promise<Bag> {
    for (let attempts = 0; attempts < 100; attempts++) {
      const response = await call("board", "Fixture");
      if (response.status === 200 && response.result.revision) return response.result;
      await delay(25);
    }
    throw Error("The HTTP bridge did not reconnect: " + stderr);
  }
  const initial = await readyBoard();
  assert.equal(initial.blocks.find((block: Bag) => block.id === "block:b")?.work_round, 0, stderr);
  const stale = await call("reviewAction", "Fixture", {
    op: "verdict.accept", block: "block:b", expectedRound: 0, expectedCheckout: join(dir, "older-checkout"), text: "",
  });
  assert.notEqual(stale.status, 200);
  assert.match(JSON.stringify(stale.result), /checkout changed/);
  assert.deepEqual(loadState(state).verdicts, {});
  const calls = () => parseCompleteCallLog(readFileSync(join(dir, "calls"), "utf8"));
  const reads = () => calls().filter(call => Array.isArray(call) && call[0] === "do" && call[1] === "-s").length;
  const before = reads();
  const unlock = tryAcquireLock(workLockPath(state, "block:b"));
  assert.ok(unlock);
  const accept = cli("accept", "Worker", "reviewed from CLI");
  const reject = call("reviewAction", "Fixture", { op: "verdict.reject", block: "block:b", expectedRound: 0, text: "missing report" });
  try {
    await until(() => reads() >= before + 3, () => stderr + daemon.errors());
  } finally { unlock(); }
  const [a, b] = await Promise.all([accept, reject]);
  assert.notEqual(a.code === 0, b.status === 200, JSON.stringify({ a, b }));
  const winner = loadState(state).verdicts["block:b"];
  assert.equal(winner.verdict, a.code === 0 ? "accepted" : "rejected");
  assert.equal(winner.by, a.code === 0 ? null : "app");
  assert.equal(winner.round, 0);
  const audit = () => readFileSync(join(dir, "Fixture", "actions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(audit().filter(row => row.action === "accept" || row.action === "reject").length, 1);
  assert.equal(calls().filter(call => Array.isArray(call) && call[0] === "send").length, a.code === 0 ? 0 : 1);

  // Keep automatic starts out of this manual claim case, regardless of which concurrent verdict won.
  updateState(state, st => {
    st.verdicts = {};
    st.queue = [queueRow("Next")];
  });
  const wait = await call("reviewAction", "Fixture", { op: "queue.start", name: "Next", expectedQueueId: "next", expectedAfter: "block:b" });
  assert.notEqual(wait.status, 200);
  assert.match(JSON.stringify(wait.result), /checkout.*gone/);
  assert.equal(loadState(state).queue[0].status, "failed");
  assert.equal(audit().filter(row => row.action === "queue_failed").length, 1);
  assert.equal(calls().filter(call => Array.isArray(call) && call[0] === "window").length, 0);
  daemon.child.kill("SIGTERM");
  await daemon.exited;
  daemon = runner(env, "--daemon");
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  await readyBoard();
  const persisted = JSON.parse((await cli("queue", "--json")).out);
  assert.equal(persisted[0].status, "failed");
  assert.match(persisted[0].error, /checkout.*gone/);
  assert.equal(persisted[0].identity, undefined);
  const wrongEntry = await call("reviewAction", "Fixture", { op: "queue.cancel", name: "Next", expectedQueueId: "older-next" });
  assert.notEqual(wrongEntry.status, 200);
  assert.match(JSON.stringify(wrongEntry.result), /different queued burst/);
  assert.equal(calls().filter(call => Array.isArray(call) && call[0] === "window").length, 0);

  // Hold the Rex acknowledgement after the manual worker has durably claimed its resources.
  const checkout = join(dir, "checkout");
  execFileSync("git", ["init", "-q", "-b", "feature", checkout]);
  execFileSync("git", ["-C", checkout, "-c", "user.name=Fixture", "-c", "user.email=test@example.test", "commit", "-qm", "base", "--allow-empty"]);
  updateState(state, st => {
    st.spawned["block:b"].dir = checkout;
    st.spawned["block:b"].branch = "feature";
    st.queue = [queueRow("Launch")];
  });
  writeFileSync(join(dir, "hold-create"), "");
  const creates = () => calls().filter(call => Array.isArray(call) && call[0] === "window" && call[1] === "new");
  const submit = () => call("reviewAction", "Fixture", { op: "queue.start", name: "Launch", expectedQueueId: "launch",
    expectedAfter: "block:b", expectedCheckout: checkout });
  const launch = submit().catch(error => ({ status: 0, result: String(error) }));
  await until(() => creates().length === 1, () => stderr + daemon.errors() + JSON.stringify(loadState(state).queue));
  assert.equal(existsSync(join(dir, "launch-inherited-host-canary")), false);
  const admitted = loadState(state).queue[0].claim;
  assert.equal(admitted.dispatching, true);
  assert.equal(admitted.resources.checkout, realpathSync(checkout));
  assert.equal(admitted.owner?.scope, realpathSync(dir));
  daemon.child.kill("SIGKILL");
  assert.deepEqual(await daemon.exited, [null, "SIGKILL"]);
  assert.notEqual((await launch).status, 200);
  daemon = runner(env, "--daemon");
  await until(() => loadState(state).queue[0].status === "failed", daemon.errors);
  assert.match((await cli("queue", "--json")).out, /Launch outcome unknown/);
  assert.notEqual((await readyBoard()).revision.epoch, initial.revision.epoch);
  const retry = await submit();
  assert.notEqual(retry.status, 200);
  assert.match(JSON.stringify(retry.result), /may have started in Rex/);
  assert.equal(creates().length, 1);
});

// Real stdio, socket, FIFO and file locks. All Rex calls resolve to this isolated fake executable.
test("overlapping clients share one unconfigured Board sample and one revision, and a later read answers from it while sampling again", async (t) => {
  const { dir, env } = fixture();
  fakeRex(dir);
  writeFileSync(join(dir, "slow-board"), "");
  const daemon = runner(env, "--daemon");
  t.after(async () => {
    daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  const relay = runner(env, "--connect");
  t.after(() => relay.child.kill());
  const ask = (id: number) => JSON.stringify({ id, op: "board", effort: "Fixture" });
  relay.child.stdin.write(`${ask(1)}\n${ask(2)}\n`);
  const reply = (id: number) => until(() => relay.messages().find((m) => m.id === id), () => [daemon.errors(), relay.errors()].join("\n"));
  const [first, overlapping] = await Promise.all([reply(1), reply(2)]);
  assert.equal(first.result?.revision?.sequence, 1, JSON.stringify(first));
  assert.deepEqual(overlapping.result, first.result);
  const snapCalls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line)).filter((call) => call.op === "snap" && call.args?.sid);
  assert.equal(snapCalls().length, 1);
  // Within the effort's interval, the next read is the last sample at once; the second sample runs behind it.
  relay.child.stdin.write(`${ask(3)}\n`);
  assert.deepEqual((await reply(3)).result, first.result);
  await until(() => snapCalls().length === 2, () => [daemon.errors(), relay.errors()].join("\n"));
  // Once that sample is published, a read answers with it: a newer revision.
  for (let id = 4; ; id++) {
    relay.child.stdin.write(`${ask(id)}\n`);
    if ((await reply(id)).result.revision.sequence > first.result.revision.sequence) break;
    assert.ok(id < 200, "the second sample never reached a read");
    await delay(25);
  }
});

test("one trace follows the IPC handler, relay and engine socket for successful and failed reads", async (t) => {
  const { dir, env } = fixture();
  fakeRex(dir);
  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const traceFile = join(dir, "trace.jsonl");
  const daemon = spawn(process.execPath, [entry, "serve", "--daemon"], {
    env: { ...env, REX_EFFORT_TRACE_FILE: traceFile }, stdio: "ignore",
  });
  const daemonExited = once(daemon, "exit");
  t.after(async () => {
    daemon.kill("SIGTERM");
    await daemonExited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")));

  const exporter = new InMemorySpanExporter();
  initializeTelemetry(exporter);
  const relay = spawn(process.execPath, [entry, "serve", "--connect"], { env, stdio: ["pipe", "pipe", "ignore"] });
  const relayExited = once(relay, "exit");
  const link = serveLink({ start: () => relay, engine: "typescript", onEvent() {}, onState() {} });
  t.after(async () => {
    link.stop();
    relay.kill();
    await relayExited;
  });
  link.start();
  await until(link.up);

  const capture = (block: string) => traceOperation("ipc", "capture", () => link.requestEngine("screen", { block }));
  await Promise.all([
    capture("block:private-input").then(result => assert.equal(result, "screen:block:private-input")),
    assert.rejects(capture("block:private-invalid"), { code: "operation_failed", message: "private error message" }),
  ]);
  assert.deepEqual(await link.request("poll", { version: 1, params: {}, traceparent: "private malformed context" }), { ok: true });
  await flushTelemetry();
  daemon.kill("SIGTERM");
  assert.deepEqual(await daemonExited, [0, null]);

  const spans = exporter.getFinishedSpans();
  const clientSpans = spans.filter(span => span.name === "effort.client.screen");
  assert.equal(clientSpans.length, 2);
  assert.notEqual(clientSpans[0].spanContext().traceId, clientSpans[1].spanContext().traceId);
  const file = readFileSync(traceFile, "utf8");
  assert.doesNotMatch(file, /private/);
  const exported = file.trim().split("\n").map(line => JSON.parse(line));
  const hostSpans = exported.filter(span => span.name === "effort.host.screen");
  assert.equal(hostSpans.length, 2);
  for (const client of clientSpans) {
    const { traceId, spanId } = client.spanContext();
    const ipc = spans.find(span => span.name === "effort.ipc.capture" && span.spanContext().traceId === traceId);
    const host = hostSpans.find(span => span.traceId === traceId);
    assert.ok(ipc && host);
    assert.equal(client.parentSpanContext?.spanId, ipc.spanContext().spanId);
    assert.equal(host.parentSpanId, spanId);
    assert.equal(host.status, client.status.code);
    assert.equal(ipc.status.code, client.status.code);
    assert.equal(host.errorType, client.attributes["error.type"]);
    assert.deepEqual(client.events, []);
    assert.deepEqual(client.attributes, client.status.code === SpanStatusCode.ERROR ? { "error.type": "operation_failed" } : {});
  }
  assert.deepEqual(clientSpans.map(span => span.status.code).sort(), [SpanStatusCode.UNSET, SpanStatusCode.ERROR]);
  const publicFields = spans.map(({ name, attributes, status, events, links }) => ({ name, attributes, status, events, links }));
  assert.doesNotMatch(JSON.stringify(publicFields), /private/);
  const poll = exported.find(span => span.name === "effort.host.poll");
  assert.ok(poll);
  assert.equal(poll.parentSpanId, undefined);
});

test("a daemon owns the engine across relay disconnects, emits per-block updates and delivers each signal once", async (t) => {
  const { dir, env } = fixture();
  writeFileSync(
    join(dir, "efforts", "fixture.json"),
    JSON.stringify({
      name: "fixture",
      session: "Fixture",
      orchestrator: "Captain",
      interval: 1000,
      pr_poll_seconds: 3600,
    }),
  );
  fakeRex(dir);
  const daemon = runner(env, "--daemon");
  t.after(async () => {
    if (daemon.child.exitCode === null && daemon.child.signalCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  for (let round = 0; round < 2; round++) {
    const relay = runner(env, "--connect");
    t.after(() => {
      relay.child.kill();
    });
    const send = (id: number, op: string, fields: Bag = {}) =>
      relay.child.stdin.write(JSON.stringify({ id, op, ...fields }) + "\n");
    send(1, "board", { effort: "fixture" });
    send(2, "ping");
    send(3, "unknown");
    const home = await until(
      () => relay.messages().find((m) => m.id === 1),
      () => [daemon.errors(), relay.errors()].join("\n"),
    );
    assert.equal(home.result?.engine, "serve", JSON.stringify(home));
    assert.equal(home.result.orchestrator, "block:c");
    // The daemon answers each request as it finishes, in no fixed order: the board's answer does not mean the others are in.
    const answer = (id: number) => until(() => relay.messages().find((m) => m.id === id), daemon.errors);
    const ping = (await answer(2)).result;
    assert.equal(ping.pid, daemon.child.pid);
    assert.equal(ping.runtime, "typescript");
    assert.equal(ping.protocol.version, 1);
    assert.equal(ping.protocol.traceContext, "w3c");
    assert.ok(ping.protocol.operations.includes("board"));
    assert.ok(ping.protocol.operations.includes("burst.check"));
    send(6, "burst.check", { version: 1, params: { effort: "fixture", dir } });
    const check = await answer(6);
    assert.equal(check.version, 1);
    assert.equal(check.result?.agent, "claude", JSON.stringify(check));
    send(7, "burst.check", { effort: "fixture" });
    assert.match((await answer(7)).error, /unknown op/);
    assert.ok((await answer(3)).error);
    assert.ok(relay.messages().some((m) => m.engine === "typescript" && m.link && m.version === 1));
    send(5, "board", { version: 1, params: { effort: "fixture" } });
    const versioned = await answer(5);
    assert.equal(versioned.version, 1);
    assert.equal(versioned.result.orchestrator, home.result.orchestrator);
    for (const [i, [op, version, params, code]] of [
      ["board", 2, { effort: "fixture" }, "unsupported_version"],
      ["operation.unknown", 1, {}, "unsupported_operation"],
      ["burst.create", 1, { effort: "fixture", requestId: "../escape", task: "task" }, "invalid_request"],
      ["burst.check", 1, { effort: "/etc/private.json" }, "invalid_request"],
      ["burst.check", 1, { effort: "fixture", skills: ["", 5] }, "invalid_request"],
      ["burst.check", 1, { effort: "fixture", approved: true }, "invalid_request"],
      ["board", 1, { effort: ["fixture"] }, "invalid_request"],
      ["board", 1, { effort: "/etc/fixture.json" }, "invalid_request"],
      ["board", 1, { effort: "fixture", approved: true }, "invalid_request"],
      ["poll", 1, null, "invalid_request"],
      ["call", 1, { method: "emit" }, "invalid_request"],
    ].entries()) {
      const id = 10 + i;
      send(id, String(op), { version, params });
      const rejected = await answer(id);
      assert.deepEqual(Object.keys(rejected).sort(), ["code", "error", "id", "version"]);
      assert.equal(rejected.code, code);
    }
    if (round === 0) {
      assert.ok(!readFileSync(join(dir, "calls"), "utf8").includes('"method":"emit"'));
      appendFileSync(
        join(dir, "fixture/actions.jsonl"),
        JSON.stringify({
          at: new Date().toISOString(),
          effort: "fixture",
          by: "block:b",
          action: "done",
          block: "block:b",
          name: "Worker",
          text: "report",
        }) + "\n",
      );
      await until(
        () => relay.messages().some((m) => m.patch?.fields?.inbox?.some((i: Bag) => i.kind === "done")),
        daemon.errors,
      );
      send(4, "call", { method: "emit" });
      await until(() => readFileSync(join(dir, "calls"), "utf8").includes('"only":"block:b"'), daemon.errors);
      await until(() => relay.messages().some(m => m.event?.block === "block:b" && m.version === 1),
        () => relay.errors() + daemon.errors());
    }
    relay.child.stdin.end();
    const [code] = await relay.exited;
    assert.equal(code, 0, relay.errors());
    assert.equal(daemon.child.exitCode, null);
  }
  const sent = readFileSync(join(dir, "calls"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((q) => q[0] === "send");
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.equal(sent[0][2], "block:c");
  assert.equal(readFileSync(join(dir, "fixture/engine.lock"), "utf8").trim(), "serve " + daemon.child.pid);

  const lifecycle = runner(env, "--connect");
  t.after(() => lifecycle.child.kill());
  const send = (id: number, op: string, fields: Bag) => lifecycle.child.stdin.write(JSON.stringify({ id, op, ...fields }) + "\n");
  const answer = (id: number) => until(() => lifecycle.messages().find((m) => m.id === id), daemon.errors);
  send(1, "board", { effort: "fixture" });
  const live = (await answer(1)).result;
  send(2, "call", { method: "emit_close" });
  const closing = await until(() => lifecycle.messages().find((m) => m.patch?.summary?.name === "fixture" && m.patch.boardRevision), daemon.errors);
  const closed = lifecycle.messages().find((m) => m.patch?.home?.blocks.length === 0)?.patch;
  assert.ok(closed);
  assert.deepEqual(closing.patch.boardRevision, closed.revision);
  assert.equal(closed.revision.epoch, live.revision.epoch);
  assert.ok(closed.revision.sequence > live.revision.sequence);
  send(3, "call", { method: "emit_reopen" });
  const reopened = await until(() => lifecycle.messages().find((m) => m.patch?.home?.blocks.length > 0 && m.patch.revision.sequence > closed.revision.sequence), daemon.errors);
  assert.equal(reopened.patch.revision.epoch, closed.revision.epoch);
  assert.ok(reopened.patch.revision.sequence > closed.revision.sequence);
  lifecycle.child.stdin.end();
  assert.equal((await lifecycle.exited)[0], 0);
});

test("desktop checkout commands and the CLI preserve the exact fork and parent through conflicts and resume", async (t) => {
  const { dir, env } = fixture();
  mkdirSync(join(dir, "project"));
  const repo = realpathSync(join(dir, "project"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.com");
  writeFileSync(join(repo, "shared.txt"), "base\n");
  git(repo, "add", "shared.txt");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(dir, "efforts/fixture.json"), JSON.stringify({
    name: "fixture", session: "Fixture", orchestrator: "Captain", interval: 1000,
    own_checkout: { path: repo, main: repo, branch: "main", base: "main", base_commit: base },
    burst: { worktrees: join(dir, "forks") },
  }));
  mkdirSync(join(dir, "forks"));
  writeFileSync(join(dir, "checkout-root"), repo);
  updateState({ state: join(dir, "fixture", "state.json") }, st => {
    st.predecessors = { "block:b": "block:previous" };
  });
  fakeRex(dir);
  const daemon = runner(env, "--daemon");
  t.after(async () => {
    daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(join(dir, "serve.sock")), daemon.errors);
  const relay = runner(env, "--connect");
  const desktop = serveLink({ start: () => relay.child, engine: "typescript", onEvent() {}, onState() {} });
  t.after(async () => {
    desktop.stop();
    relay.child.kill();
    await relay.exited;
  });
  desktop.start();
  await until(desktop.up, daemon.errors);
  assert.deepEqual(await desktop.requestEngine("caller.resolve", { effort: "fixture", block: "block:previous" }),
    { effort: "fixture", block: "block:b" });
  assert.deepEqual(await desktop.requestEngine("caller.resolve", { effort: "fixture", block: "block:unrelated" }),
    { effort: "fixture" });

  const entry = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const cli = async (cwd: string, ...args: string[]) => {
    const child = spawn(process.execPath, [entry, "-e", "fixture", ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", part => { stdout += part; });
    child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
    const [code] = await once(child, "close");
    return { stdout, stderr, code };
  };
  const fork = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "fork", path: repo, name: "Side" });
  assert.deepEqual([fork.parent, fork.commit, fork.branch], [repo, base, "side"]);
  assert.ok(fork.path && existsSync(fork.path));
  const child = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "fork", path: fork.path, name: "Child" });
  assert.equal(child.parent, fork.path);

  writeFileSync(join(fork.path, "shared.txt"), "fork\n");
  const checkpoint = await cli(fork.path, "checkpoint", "fork work", "--json");
  assert.equal(checkpoint.code, 0, checkpoint.stderr);
  assert.equal(JSON.parse(checkpoint.stdout).path, fork.path);
  writeFileSync(join(repo, "shared.txt"), "parent\n");
  git(repo, "add", "shared.txt");
  git(repo, "commit", "-qm", "parent work");
  const parentHead = git(repo, "rev-parse", "HEAD");

  await assert.rejects(() => desktop.requestEngine("checkout.action", {
    effort: "fixture", action: "merge-back", path: fork.path!,
    expected: { main: repo, branch: "side", head: base, parent: repo, baseCommit: base, fork: "Side" },
  }), /changed since the Board showed it/); // the pathname and branch still exist, but its observed head moved

  const conflict = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "merge-back", path: fork.path });
  assert.deepEqual([conflict.exitCode, conflict.state, conflict.path, conflict.parent, conflict.conflicts], [1, "conflicts", fork.path, repo, ["shared.txt"]]);
  assert.equal(git(repo, "rev-parse", "HEAD"), parentHead);
  assert.ok(!existsSync(join(repo, ".git/MERGE_HEAD")));
  const cliConflict = await cli(repo, "merge-back", "Side");
  assert.equal(cliConflict.code, 1);
  assert.equal(cliConflict.stdout.trim(), conflict.text);
  const resolving = await cli(repo, "merge-back", "Side", "--resolve", "fork");
  assert.equal(resolving.code, 0, resolving.stderr);
  assert.match(resolving.stdout, /resolving in fork/);
  writeFileSync(join(fork.path, "shared.txt"), "resolved\n");
  git(fork.path, "add", "shared.txt");
  git(fork.path, "commit", "-qm", "resolve both edits");

  const merged = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "merge-back", path: fork.path });
  assert.deepEqual([merged.state, merged.path, merged.parent], ["merged", fork.path, repo]);
  assert.equal(readFileSync(join(repo, "shared.txt"), "utf8"), "resolved\n");
  assert.ok(!existsSync(fork.path));
  assert.ok(child.path);
  const caught = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "catch-up", path: child.path });
  assert.deepEqual([caught.state, caught.path], ["caught up", child.path]);
  const saved = await desktop.requestEngine("checkout.action", { effort: "fixture", action: "abandon", path: child.path });
  assert.deepEqual([saved.path, saved.commit], [child.path, git(repo, "rev-parse", saved.branch!)]);
  assert.ok(!existsSync(child.path));
  const handoff = await desktop.requestEngine("handoff", { effort: "fixture" });
  assert.match(handoff.text, /Rex session `session:1`/);

  // Ctrl+C while asking the checkout's writer must cancel the host's wait, not leave an unattended fork behind.
  writeFileSync(join(repo, "shared.txt"), "writer draft\n");
  const blocked = spawn(process.execPath, [entry, "-e", "fixture", "fork", "Cancelled", "--ask-writer"], { cwd: repo, env, stdio: "ignore" });
  const stopped = once(blocked, "exit");
  t.after(() => blocked.kill());
  await until(() => readFileSync(join(dir, "calls"), "utf8").includes(`"sendPid":${daemon.child.pid}`), daemon.errors);
  blocked.kill("SIGINT");
  assert.deepEqual(await stopped, [null, "SIGINT"]);
  git(repo, "add", "shared.txt");
  git(repo, "commit", "-qm", "the writer's later checkpoint");
  await delay(2300);
  assert.equal(git(repo, "branch", "--list", "cancelled"), "");
});

test("a writer can checkpoint while the hosted fork pool is full", { timeout: 20_000 }, async (t) => {
  const { dir, env } = fixture();
  const repo = join(dir, "project");
  mkdirSync(repo);
  const path = realpathSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", path, ...args], { env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  writeFileSync(join(path, "shared.txt"), "base\n");
  git("add", "shared.txt");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const worktrees = join(dir, "forks");
  mkdirSync(worktrees);
  writeFileSync(join(dir, "efforts/fixture.json"), JSON.stringify({
    session: "Fixture", orchestrator: "Captain", interval: 1000, auto_detach: false,
    own_checkout: { path, main: path, branch: "main", base: "main", base_commit: base },
    burst: { worktrees, fork_checkpoint_seconds: 30 },
  }));
  writeFileSync(join(path, "shared.txt"), "writer draft\n");
  writeFileSync(join(dir, "checkout-root"), path);
  writeFileSync(join(dir, "writer-working"), "");
  // Stretch the metadata window and fail on overlap so the concurrency assertion does not depend on Git timing.
  writeFileSync(join(dir, "git"), `#!/bin/sh
if [ "$3" != worktree ] || [ "$4" != add ]; then
  exec /usr/bin/git "$@"
fi
busy="$REX_EFFORT_HOME/worktree-add-active"
mkdir "$busy" || exit 1
trap 'rmdir "$busy"' EXIT
sleep 1
/usr/bin/git "$@"
`, { mode: 0o700 });
  fakeRex(dir);
  const daemon = runner(env, "--daemon");
  const socket = join(dir, "serve.sock");
  const client = serveLink({
    start: () => createConnection(socket), engine: "typescript", onEvent() {}, onState() {},
  });
  t.after(async () => {
    client.stop();
    daemon.child.kill("SIGTERM");
    await daemon.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(socket), daemon.errors);
  client.start();
  await until(client.up, daemon.errors);

  const effort = "fixture";
  const names = ["Waiting-A", "Waiting-B", "Waiting-C", "Waiting-D"];
  const forkViaCliRoute = (name: string) => client.requestEngine("checkout.run", {
    effort, caller: { cwd: path, block: "block:b" }, request: { command: "fork", name, askWriter: true },
  });
  const waiting = Promise.allSettled(names.map((name, index) =>
    index % 2 ? forkViaCliRoute(name) : client.requestEngine("checkout.action", { effort, action: "fork", path, name })));
  await until(() => {
    const calls = readFileSync(join(dir, "calls"), "utf8");
    return names.every(name => calls.includes(name + " is being forked from your checkout"));
  }, daemon.errors);
  assert.deepEqual(git("branch", "--list", "waiting-*"), "");
  // A fifth fork waits for a slot instead of being refused. It starts once the checkpoint frees the pool.
  const overflow = forkViaCliRoute("Overflow");
  assert.equal(await Promise.race([overflow.then(() => "answered", () => "answered"), delay(300, "waiting")]), "waiting");

  const checkpoint = await client.requestEngine("checkout.run", {
    effort, caller: { cwd: path, block: "block:c" }, request: { command: "checkpoint", what: "safe point" },
  });
  assert.equal(checkpoint.commit, git("rev-parse", "HEAD"));
  assert.notEqual(checkpoint.commit, base);
  for (const result of await waiting) {
    assert.equal(result.status, "fulfilled", result.status === "rejected" ? String(result.reason) : "");
    if (result.status !== "fulfilled") continue;
    assert.equal(result.value.output.how, "checkpoint");
    assert.equal(result.value.commit, checkpoint.commit);
    assert.ok(result.value.path && existsSync(result.value.path));
  }
  // The checkout was clean by the time it started, so it forks from the checkpoint without asking again.
  const late = await overflow;
  assert.equal(late.commit, checkpoint.commit);
  assert.ok(late.path && existsSync(late.path));
});

test("the terminal Board runs in a PTY, applies the theme, handles keyboard and right-click copy, and restores the terminal", async (t) => {
  const { dir, env } = fixture(),
    entry = new URL("../../../../engine/node/src/engine/boardTui.ts", import.meta.url).href,
    core = new URL("../../../../engine/node/src/engine/core.ts", import.meta.url).href;
  const repo = join(dir, "checkout");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base");
  git("branch", "taken");
  writeFileSync(
    join(dir, "efforts/test.json"),
    JSON.stringify({ session: "Test", theme: "nord", interval: 1000, auto_detach: false }),
  );
  const raw = {
    block: {
      block_id: "block:fixture",
      label: "Runner",
      creator_name: "com.superlogical.terminal",
      placement: "detached",
    },
    status: { records: [{ state: "working", app: "codex" }] },
    process: { foreground: { cwd: repo } },
    screen: { content: "terminal preview" },
  };
  writeFileSync(
    join(dir, "rex"),
    "#!" +
      process.execPath +
      "\n" +
      [
        "const args=process.argv.slice(2);",
        'if(args.some(s=>s.endsWith("watch.lua")))setInterval(()=>{},60000);',
        'else if(args.includes("--args")){const p=JSON.parse(args.at(-1)); console.log(JSON.stringify(p.name?{sid:"session:test"}:' +
          JSON.stringify({ view: { windows: [] }, blocks: [raw] }) +
          "));}",
        'else if(args.includes("list"))console.log(JSON.stringify({sessions:[]}));else console.log("{}");',
      ].join("\n"),
    { mode: 0o700 },
  );
  writeFileSync(join(dir, "pbcopy"), '#!/bin/sh\n/bin/cat > "$HOME/clipboard"\n', { mode: 0o700 });
  writeFileSync(
    join(dir, "client.mjs"),
    "import {tuiCommand} from " +
      JSON.stringify(entry) +
      ";import {loadConfig} from " +
      JSON.stringify(core) +
      ';await tuiCommand(loadConfig("test"));\n',
  );
  const launch = join(dir, "board.sh");
  writeFileSync(
    launch,
    '#!/bin/sh\nstty cols 140 rows 36\nexec "' + process.execPath.replaceAll('"', '\\"') + '" "$HOME/client.mjs"\n',
    { mode: 0o700 },
  );
  // BSD script requires a controlling terminal itself. macOS ships Expect, whose spawn allocates one from a pipe.
  const mac = process.platform === "darwin";
  const argv = mac
    ? [
        "-c",
        [
          "set timeout -1",
          "spawn -noecho $env(HOME)/board.sh",
          "fconfigure stdin -blocking 0 -translation binary -buffering none",
          "fileevent stdin readable {if {[eof stdin]} {fileevent stdin readable {}} else {send -raw -- [read stdin]}}",
          "expect eof",
          "exit [lindex [wait] 3]",
        ].join("\n"),
      ]
    : ["-q", "-e", "-c", launch, "/dev/null"];
  const p = spawn(mac ? "expect" : "script", argv, { env: { ...env, REX_EFFORT_DIRECT_ENGINE: "1" }, cwd: dir });
  let out = "";
  p.stdout.on("data", (b) => {
    out += b.toString();
  });
  p.stderr.on("data", (b) => {
    out += b.toString();
  });
  const exited = once(p, "exit");
  t.after(async () => {
    if (p.exitCode === null && p.signalCode === null) p.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(
    () => out.includes("Nothing needs you"),
    () => out.slice(-500),
  );
  assert.ok(out.includes("\x1b[38;2;136;192;208m"), "nord accent");
  p.stdin.write("2");
  await until(
    () => out.includes("Runner"),
    () => out.slice(-500),
  );
  p.stdin.write("\x1b[<2;4;5M\x1b[<2;4;5m");
  const clipboard = join(dir, "clipboard");
  await until(() => existsSync(clipboard) && readFileSync(clipboard, "utf8") === "block:fixture");
  p.stdin.write("v");
  await until(() => out.includes("terminal preview"));
  p.stdin.write("S");
  await until(() => out.includes("edit globally"));
  p.stdin.write("3");
  await until(() => out.includes("Enter checkout actions"));
  p.stdin.write("\r");
  await until(() => out.includes("Fork…"));
  p.stdin.write("\r");
  await until(() => out.includes("New checkout name"));
  p.stdin.write("taken\r");
  await until(() => out.includes("branch taken exists: give --branch for another"), () => out.slice(-1200));
  p.stdin.write("q");
  await until(() => out.includes("Press q again"));
  p.stdin.write("q");
  const [code] = await exited;
  assert.equal(code, 0, out.slice(-500));
  assert.ok(out.includes("\x1b[?1006l"));
  assert.ok(out.includes("\x1b[?1049l"));
});

test("a Board yields its effort lock during service startup, before the service has claimed any effort", async (t) => {
  const { dir, env } = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const core = new URL("../../../../engine/node/src/engine/core.ts", import.meta.url).href,
    acting = new URL("../../../../engine/node/src/engine/acting.ts", import.meta.url).href;
  const js = [
    "import assert from 'node:assert/strict'",
    "import { acquireLock,engineOf,loadConfig,stateDir } from " + JSON.stringify(core),
    "import { holdEngine } from " + JSON.stringify(acting),
    "const cfg=loadConfig('example'), board=await holdEngine(cfg,'board')",
    "assert.equal(engineOf(cfg),'board')",
    "const serve=await acquireLock(stateDir+'/serve.lock',true)",
    "assert.equal(await holdEngine(cfg,'board',board),null)",
    "assert.equal(engineOf(cfg),null)",
    "assert.equal(await holdEngine(cfg,'board'),null)",
    "serve()",
    "const next=await holdEngine(cfg,'board'); assert.ok(next);next()",
  ].join(";\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", js], { env });
  let stderr = "";
  child.stderr.on("data", (b) => {
    stderr += b.toString();
  });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, stderr);
});

test("first portfolio response on an empty Lua host", async (t) => {
  const { dir, env } = fixture();
  writeFileSync(join(dir, "rex"), [
    "#!" + process.execPath,
    'const fs = require("node:fs");',
    'const { createInterface } = require("node:readline");',
    'const { fifo } = JSON.parse(process.argv.at(-1));',
    'const rows = createInterface({input: fs.createReadStream(fifo)});',
    'rows.on("line", line => {',
    '  const q = JSON.parse(line);',
    '  const fixture = q.args?.fixture;',
    '  const sessions = fixture === "nonempty" ? [{session_id:"session:keep",label:"Keep",extra:12}] : fixture === "array" ? [] : fixture === "malformed" ? {unexpected:1} : {};',
    '  const result = {sessions, extra:"keep"};',
    '  console.log(JSON.stringify(fixture === "error" ? {id:q.id,error:"session list denied"} : {id:q.id,result}));',
    '});',
  ].join("\n"), { mode: 0o700 });
  const p = runner(env);
  t.after(async () => {
    p.child.kill("SIGTERM");
    await p.exited;
    rmSync(dir, { recursive: true, force: true });
  });
  const send = async (id: number, op: string, fields: Bag = {}) => {
    p.child.stdin.write(JSON.stringify({ id, op, ...fields }) + "\n");
    for (let attempt = 0; attempt < 360; attempt++) {
      const reply = p.messages().find(m => m.id === id);
      if (reply) return reply;
      await delay(50);
    }
    throw new Error("no reply to " + op + " " + p.errors());
  };
  // First application read; the service starts its model from the empty wire shape.
  const first = await send(1, "portfolio");
  assert.deepEqual(first, { id: 1, result: [] }, p.errors());
  const rpc = (id: number, fixture: string, method = "session.list") =>
    send(id, "call", { method, args: { fixture } });
  assert.deepEqual((await rpc(2, "empty")).result, { sessions: [], extra: "keep" });
  assert.deepEqual((await rpc(3, "array")).result, { sessions: [], extra: "keep" });
  assert.deepEqual((await rpc(4, "nonempty")).result, { sessions: [{ session_id: "session:keep", label: "Keep", extra: 12 }], extra: "keep" });
  assert.match((await rpc(5, "malformed")).error, /session\.list/);
  assert.equal((await rpc(6, "error")).error, "session list denied");
  assert.deepEqual((await rpc(7, "empty", "unrelated")).result, { sessions: {}, extra: "keep" });
});
