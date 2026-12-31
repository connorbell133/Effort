import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";

test("one portfolio request resolves shared project config once and the next sees edits", (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "efforts");
  mkdirSync(config);
  const project = { host: "local", root };
  for (const name of ["first", "second", "third"]) {
    writeFileSync(join(config, name + ".json"), JSON.stringify({ session: name, project }));
  }
  const program = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { ServiceModel } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    import { projectConfigUpdate } from ${JSON.stringify(new URL("./projectConfig.ts", import.meta.url).href)};
    const model = new ServiceModel({ up: true, request: async () => ({ sessions: [] }) }, () => {});
    await model.tick();
    const cfg = loadConfig("first");
    projectConfigUpdate(cfg, { name: "Initial" });
    const read = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = function(path, ...args) {
      if (typeof path === "string" && path.includes("/projects/")) reads++;
      return read.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    const first = await model.query({ op: "portfolio" });
    assert.deepEqual(first.map(e => e.projectName), ["Initial", "Initial", "Initial"]);
    assert.equal(reads, 2, "one read to resolve project ownership and one to load settings");
    projectConfigUpdate(cfg, { name: "Updated" });
    const second = await model.query({ op: "portfolio" });
    assert.deepEqual(second.map(e => e.projectName), ["Updated", "Updated", "Updated"]);
    await model.close();
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: join(root, "state") },
    stdio: "pipe",
  });
});

test("resolving projects asks Rex about each effort at most once, however many efforts there are", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "effort-service-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = Array.from({ length: 8 }, (_, index) => "effort-" + index);
  mkdirSync(join(root, "efforts"));
  mkdirSync(join(root, "elsewhere"));
  // No project or checkout is recorded: only the orchestrator's folder says which project an effort belongs to.
  for (const name of [...names, "ended"]) writeFileSync(join(root, "efforts", name + ".json"), JSON.stringify({
    session: name, orchestrator: "Lead", ...(name === "effort-3" && { burst: { profiles: { legacy: { model: "kept" } } } }),
  }));
  const calls = join(root, "calls");
  // A Rex that answers the same as the link, for whatever is still asked of a separate process.
  writeFileSync(join(root, "rex"), `#!${process.execPath}
    require("node:fs").appendFileSync(${JSON.stringify(calls)}, "call\\n");
    const args = process.argv.slice(2), query = JSON.parse(args.at(-1).startsWith("{") ? args.at(-1) : "{}");
    const { snap } = require(${JSON.stringify(join(root, "snap.cjs"))});
    console.log(JSON.stringify(snap(query)));`, { mode: 0o755 });
  writeFileSync(join(root, "snap.cjs"), `
    const root = ${JSON.stringify(root)};
    exports.snap = ({ sid, name }) => name !== undefined
      ? { sid: name.startsWith("effort-") ? "session:" + name : name.startsWith("session:") ? name : null, label: name.replace("session:", "") }
      : { view: { windows: [] }, blocks: [{
          block: { creator_name: "com.superlogical.terminal", block_id: "block:" + sid.slice(8), label: "Lead" },
          process: { foreground: { cwd: sid === "session:effort-7" || (sid === "session:effort-2" && require("node:fs").existsSync(root + "/moved")) ? root + "/elsewhere" : root } },
        }] };`);
  const program = `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { dirname } from "node:path";
    import { ServiceModel } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    import { projectConfig, withProjectResolution } from ${JSON.stringify(new URL("./projectConfig.ts", import.meta.url).href)};
    const { snap } = createRequire(import.meta.url)(${JSON.stringify(join(root, "snap.cjs"))});
    const names = ${JSON.stringify(names)};
    const calls = () => existsSync(${JSON.stringify(calls)}) ? readFileSync(${JSON.stringify(calls)}, "utf8").split("\\n").length - 1 : 0;
    const model = new ServiceModel({ up: true, request: async (op, q) => op === "snap" ? snap(q.args)
      : q.method === "session.list" ? { sessions: names.map(name => ({ session_id: "session:" + name, label: name })) } : {} }, () => {});
    await model.tick();
    await Promise.all([...model.lives.values()].map(live => live.running));
    const rows = await model.query({ op: "portfolio" });
    console.log(JSON.stringify({ calls: calls(), projects: Object.fromEntries(rows.map(r => [r.name, r.projectName ?? null])) }));
    const before = calls();
    for (const live of model.lives.values()) void live.mark(true, true);
    await Promise.all([...model.lives.values()].map(live => live.running));
    await model.query({ op: "portfolio" });
    assert.equal(calls(), before, "later polls use what the owner observed");
    // Asking Rex for everything, as a command does, infers the same project and the same settings.
    const observed = withProjectResolution(() => projectConfig(loadConfig("effort-0")), model.observedBlocks);
    const asked = withProjectResolution(() => projectConfig(loadConfig("effort-0")));
    assert.deepEqual(observed, asked);
    assert.equal(observed.burst.profiles.legacy.model, "kept");
    // An effort whose state cannot be read is still seen where its orchestrator is now.
    const moved = [...model.lives.values()].find(live => live.cfg.name === "effort-2");
    mkdirSync(dirname(moved.cfg.state), { recursive: true });
    writeFileSync(moved.cfg.state, "{ damaged");
    writeFileSync(${JSON.stringify(join(root, "moved"))}, "");
    await moved.mark(true, true).catch(() => {});
    await moved.running?.catch?.(() => {});
    assert.equal(model.observedBlocks(moved.cfg)[0].cwd, ${JSON.stringify(join(root, "elsewhere"))});
    await model.close();
    process.exit(0);
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: join(root, "state"), PATH: root + ":" + process.env.PATH },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const { calls: count, projects } = JSON.parse(out.trim().split("\n").at(-1)!);
  t.diagnostic(`${count} Rex processes for ${names.length} efforts`);
  assert.ok(count <= names.length, `${count} Rex processes for ${names.length} efforts`);
  assert.equal(projects["effort-7"], "elsewhere");
  assert.equal(projects["ended"], null);
  for (const name of names.slice(0, 7)) assert.equal(projects[name], basename(root));
});

test("archive inventory distinguishes an observed empty session from a failed Rex inventory", async () => {
  const { ServiceModel } = await import("./serve.ts");
  const requests: string[] = [];
  let unavailable = false;
  const link = {
    up: true,
    async request(_op: string, { method }: { method: string }) {
      requests.push(method);
      if (method === "session.list") return { sessions: [{ session_id: "session:example", label: "EFT-193-Fixture" }] };
      if (unavailable) throw Error("Rex link down");
      return { blocks: {} }; // Rex can serialize an empty Lua list as an object.
    },
  } as ConstructorParameters<typeof ServiceModel>[0];
  const service = new ServiceModel(link, () => {});
  const query = { op: "archived.inventory", effort: "EFT-193-Fixture" };
  assert.equal((await service.query(query) as { session: string }).session, "session:example");
  unavailable = true;
  await assert.rejects(service.query(query), /Rex link down/);
  assert.deepEqual(requests, ["session.list", "session.list_blocks", "session.list", "session.list_blocks"]);
  await service.close();
});

test("a Board reply waits for the work lock and refuses a newer question on that block", t => {
  const root = mkdtempSync(join(tmpdir(), "effort-board-reply-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sends = join(root, "sends.jsonl");
  writeFileSync(join(root, "rex"), `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(sends)}, JSON.stringify(process.argv.slice(2)) + "\\n");
`, { mode: 0o700 });
  const program = `
    import assert from "node:assert/strict";
    import { existsSync, readFileSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    import { ServiceModel } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { acquireLock, defaults, loadState, record, workLockPath, workRound } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    import { boardQuestionKey } from ${JSON.stringify(new URL("./model.ts", import.meta.url).href)};
    const cfg = { ...defaults, state: ${JSON.stringify(join(root,"state.json"))}, session: "Demo", name: "Demo" };
    const block = "block:worker";
    const terminal = { block: { block_id: block, creator_name: "com.superlogical.terminal", label: "Worker" },
      status: { records: [{ app: "claude", state: "idle" }] } };
    const model = new ServiceModel({ up: true, request: async () => ({ blocks: [terminal] }) }, () => {});
    const setQuestion = text => JSON.parse(record(cfg, "ask", { by: block, block, text }));
    const first = setQuestion("Should I continue?");
    const live = { cfg, sid: "session:demo", view: {}, lease: () => {}, stop() {},
      d: { asks: [{ id: block, app: "claude", question: first.text, signal: first, work_round: 0, left: [] }], conf: {} },
      mark() {} };
    model.lives.set(cfg.name, live);
    const request = { op: "board.itemAction", params: { effort: cfg.name, block, kind: "ask", expected: first.at, reply: "Yes" } };
    await delay(12);
    const second = setQuestion("Should I stop?");
    assert.notEqual(second.at, first.at);
    await assert.rejects(model.boardAction(request), /inbox item changed/);
    assert.equal(existsSync(${JSON.stringify(sends)}), false);
    assert.equal(loadState(cfg).answered[block], undefined);

    live.d.asks = [{ ...live.d.asks[0], question: second.text, signal: second }];
    const release = await acquireLock(workLockPath(cfg, block));
    const pending = model.boardAction({ ...request, params: { ...request.params, expected: second.at } });
    await delay(12);
    const third = JSON.parse(record(cfg, "ask", { by: block, block, text: "Should I wait?" }, true));
    release();
    await assert.rejects(pending, /inbox item changed/);
    assert.equal(existsSync(${JSON.stringify(sends)}), false);
    assert.equal(loadState(cfg).answered[block], undefined);

    live.d.asks = [{ ...live.d.asks[0], question: third.text, signal: third }];
    assert.deepEqual(await model.boardAction({ ...request, params: { ...request.params, expected: third.at } }), { ok: true });
    assert.equal(loadState(cfg).answered[block], third.at);
    const sent = readFileSync(${JSON.stringify(sends)}, "utf8").trim().split("\\n").map(JSON.parse);
    assert.deepEqual(sent, [["send", "-b", block, "--", "Yes"], ["send-key", "-b", block, "enter"]]);

    // A changed terminal question cannot reuse the timestamp of an unrelated Done on the same block.
    const done = JSON.parse(record(cfg, "done", { by: block, block, text: "Completed the read" }));
    const old = { ...live.d.asks[0], work_round: workRound(loadState(cfg), block).number, question: "Start a new read?", signal: done };
    terminal.status.records[0] = { app: "claude", state: "blocked", msg: "Stop this read?" };
    const current = { ...old, question: terminal.status.records[0].msg };
    live.d.asks = [current];
    await assert.rejects(model.boardAction({ ...request, params: { ...request.params, expected: boardQuestionKey(old) } }), /inbox item changed/);
    await assert.rejects(model.boardAction({ ...request, params: { ...request.params, expected: done.at } }), /inbox item changed/);
    assert.equal(readFileSync(${JSON.stringify(sends)}, "utf8").trim().split("\\n").length, 2);
    assert.deepEqual(await model.boardAction({ ...request, params: { ...request.params, expected: boardQuestionKey(current) } }), { ok: true });
    assert.equal(readFileSync(${JSON.stringify(sends)}, "utf8").trim().split("\\n").length, 4);
    await model.close();
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: root, PATH: root + ":" + process.env.PATH },
    stdio: "pipe",
    timeout: 5000,
  });
});
