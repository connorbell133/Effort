import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
