import assert from "node:assert/strict";
import { test } from "node:test";
import type { EffortAction, EffortHome, EffortSummary, ProjectConfig } from "../../../../engine/node/src/shared/effort.ts";
import * as fixtures from "../../../../engine/node/src/shared/fixtures.ts";
import { argsToHost, bare, callHost, eventFromHost, hostOf, qualify, resultFromHost, validHostName } from "@effort/gateway";

const hosts = ["studio", "mini"];

test("a connection's name is lowercase and never local", () => {
  for (const ok of ["studio", "mac-mini", "m1"]) assert.ok(validHostName(ok), ok);
  for (const bad of ["local", "Studio", "", "a b", "a@b", "-x", "x".repeat(33), 3, null]) assert.ok(!validHostName(bad), String(bad));
});

test("an id carries its host after @; a local id is unchanged", () => {
  assert.equal(qualify("main", "studio"), "main@studio");
  assert.equal(qualify("main", "local"), "main");
  assert.equal(bare("main@studio", "studio"), "main");
  assert.equal(bare("main@studio", "mini"), "main@studio");
  assert.equal(hostOf("main@studio", hosts), "studio");
  assert.equal(hostOf("My session@mini", hosts), "mini");
  assert.equal(hostOf("me@example.com", hosts), null); // not a configured host: a local name with an @
  assert.equal(hostOf("main", hosts), null);
  assert.equal(hostOf("@studio", hosts), null);
});

test("typed burst and receipt results name the same effort as the remote Board", () => {
  const result = { phase: "started", effort: "main", block: "block:aa", requestId: "burst-fixture" };
  const qualified = { ...result, effort: "main@studio", block: "block:aa@studio" };
  assert.deepEqual(resultFromHost("burst", result, "studio"), qualified);
  assert.deepEqual(resultFromHost("operationLookup", { host: "local", result }, "studio"), { host: "studio", result: qualified });
});

test("a review stays on the effort's host and preserves verdict text that looks like a block ID", () => {
  const action = { op: "verdict.reject", block: "block:b@studio", text: "block:report@mini", expectedRound: 2, expectedCheckout: "/work" };
  assert.equal(callHost("reviewAction", ["main", action], hosts), "local");
  assert.equal(callHost("reviewAction", ["main@studio", action], hosts), "studio");
  assert.deepEqual(argsToHost("reviewAction", ["main@studio", action], "studio"), ["main", { ...action, block: "block:b" }]);
  const queue = { op: "queue.start", name: "Next", expectedAfter: "block:aa@studio", expectedQueueId: "receipt" };
  assert.deepEqual(argsToHost("reviewAction", ["main@studio", queue], "studio"), ["main", { ...queue, expectedAfter: "block:aa" }]);
});

test("a host's portfolio and board come back named for it, everywhere an id is", () => {
  const rows = resultFromHost("portfolio", fixtures.portfolio, "studio") as EffortSummary[];
  for (const [i, row] of rows.entries()) {
    const was = fixtures.portfolio[i]!;
    assert.equal(row.name, `${was.name}@studio`);
    assert.equal(row.session, was.session); // the display name stays the host's own
    assert.equal(row.host, "studio");
    assert.equal(row.effort, was.effort); // a boolean, never taken for a name
    if (was.orchestrator) assert.equal(row.orchestrator, `${was.orchestrator}@studio`);
    if (was.projectKey) assert.deepEqual(JSON.parse(row.projectKey!), ["studio", JSON.parse(was.projectKey)[1]]);
    for (const [j, item] of (row.inbox ?? []).entries()) if (was.inbox![j]!.block) assert.equal(item.block, `${was.inbox![j]!.block}@studio`);
  }
  const was = fixtures.board(fixtures.portfolio[0]!.name);
  const home = resultFromHost("board", was, "studio") as EffortHome;
  assert.equal(home.name, `${was.name}@studio`);
  assert.equal(home.host, "studio");
  assert.ok(was.blocks.length > 0);
  for (const [i, block] of home.blocks.entries()) {
    assert.equal(block.id, `${was.blocks[i]!.id}@studio`);
    assert.equal(block.host, "studio");
    assert.equal(block.cwd, was.blocks[i]!.cwd);
    if (was.blocks[i]!.parent) assert.equal(block.parent, `${was.blocks[i]!.parent}@studio`);
  }
  // Nothing of the host's own ids is left where the app would ask with it.
  assert.ok(!JSON.stringify(home).match(/"block:[\w-]+"/));
  assert.equal(JSON.stringify(resultFromHost("board", was, "studio")).includes('"host":"local"'), false);
});

test("an action names its effort and blocks on the host; an effort level beside a model stays a level", () => {
  const action: EffortAction = { effort: "main", at: "2026-01-01T00:00:00Z", by: "block:aa11", action: "send", block: "block:bb22", name: "ui", text: "see block:cc33", source: { host: "local", effort: "other", block: "block:dd44" } };
  const [out] = resultFromHost("transcriptSlice", [action], "studio") as EffortAction[];
  assert.deepEqual(out, { ...action, effort: "main@studio", by: "block:aa11@studio", block: "block:bb22@studio", source: { host: "studio", effort: "other@studio", block: "block:dd44@studio" } });
  const models = { harness: "claude", current: { model: "opus", effort: "high", fast: false }, efforts: ["low", "high"] };
  assert.deepEqual(resultFromHost("models", models, "studio"), models);
  assert.deepEqual(resultFromHost("transcriptSlice", { messages: [{ id: "1", meta: { model: "opus", effort: "high" } }] }, "studio"), { messages: [{ id: "1", meta: { model: "opus", effort: "high" } }] });
  // A method that names no effort leaves an "effort" key alone.
  assert.deepEqual(resultFromHost("profiles", [{ name: "ui", effort: "high" }], "studio"), [{ name: "ui", effort: "high" }]);
});

test("a new effort and a project config come back named for the host", () => {
  assert.deepEqual(resultFromHost("addProject", { host: "local", name: "web", session: "web", path: "/x/web.json", orchestrator: "block:aa11" }, "studio"),
    { host: "studio", name: "web@studio", session: "web", path: "/x/web.json", orchestrator: "block:aa11@studio" });
  const config = { key: JSON.stringify(["local", "/src/web"]), host: "local", root: "/src/web", name: "web", folders: [], burst: {}, linear_projects: [], conflicts: [{ key: "burst.default", efforts: ["a", "b"] }] } as ProjectConfig;
  const out = resultFromHost("projectConfigUpdate", config, "studio") as ProjectConfig;
  assert.equal(out.key, JSON.stringify(["studio", "/src/web"]));
  assert.equal(out.host, "studio");
  assert.deepEqual(out.conflicts[0]!.efforts, ["a@studio", "b@studio"]);
  assert.equal(resultFromHost("board", null, "studio"), null); // not loaded yet
});

test("events are named for their host: changes, patches, a whole board", () => {
  assert.deepEqual(eventFromHost({ effort: "main", block: "block:aa11" }, "studio"), { effort: "main@studio", block: "block:aa11@studio" });
  assert.deepEqual(eventFromHost({}, "studio"), {});
  assert.deepEqual(eventFromHost({ patch: { effort: "main", block: "block:aa11", fields: { state: "idle", parent: "block:bb22" } } }, "studio"),
    { patch: { effort: "main@studio", block: "block:aa11@studio", fields: { state: "idle", parent: "block:bb22@studio" } } });
  const summary = eventFromHost({ patch: { summary: fixtures.portfolio[0]! } }, "studio");
  assert.equal("patch" in summary && "summary" in summary.patch && summary.patch.summary.name, `${fixtures.portfolio[0]!.name}@studio`);
  const whole = eventFromHost({ patch: { effort: "main", home: fixtures.board(fixtures.portfolio[0]!.name) } }, "studio");
  assert.ok("patch" in whole && "home" in whole.patch);
  assert.equal(whole.patch.effort, "main@studio");
  assert.equal(whole.patch.home.host, "studio");
});

test("diff requires both IDs on the same known host and leaves diff text intact", () => {
  assert.equal(callHost("diff", ["main", "block:worker"], hosts), "local");
  const target = ["main@studio", "block:worker@studio", true];
  assert.equal(callHost("diff", target, hosts), "studio");
  assert.deepEqual(argsToHost("diff", target, "studio"), ["main", "block:worker", true]);
  for (const mixed of [["main", "block:worker@studio"], ["main@studio", "block:worker"], ["main@studio", "block:worker@mini"]]) {
    assert.throws(() => callHost("diff", mixed, hosts), /more than one host/);
  }
  assert.throws(() => callHost("diff", ["main@missing", "block:worker@missing"], hosts), /No connection named missing/);
  assert.throws(() => callHost("diff", target, []), /No connection named studio/);
  const diff = {
    source: "checkout", base: "block:branch", branch: "block:worker",
    jj: { projectKey: '["local","/work"]', enabled: true, colocated: true },
    files: [{ path: "block:notes", old_path: "block:old", patch: "@@ -1 +1 @@\n-block:old\n+block:notes\n" }],
    note: "block:message",
  };
  assert.deepEqual(resultFromHost("diff", diff, "studio"), {
    ...diff, jj: { ...diff.jj, projectKey: '["studio","/work"]' },
  });
});

test("a call goes to the host its ids name, and to this one otherwise", () => {
  assert.equal(callHost("board", ["main@studio"], hosts), "studio");
  assert.equal(callHost("board", ["main"], hosts), "local");
  assert.equal(callHost("board", ["main@studio"], []), "local"); // no connections: nothing is another host's
  assert.equal(callHost("transcriptSlice", ["block:aa11@mini", {}], hosts), "mini");
  assert.equal(callHost("commands", ["block:aa11", "claude"], hosts), "local");
  assert.equal(callHost("burst", ["main", { parent: "block:aa11@mini", task: "x" }], hosts), "mini");
  assert.equal(callHost("send", ["main", "block:aa11", "mail me@studio"], hosts), "local"); // text is never an id
  assert.equal(callHost("openProjectLead", ["web", "studio"], hosts), "studio");
  assert.equal(callHost("addProject", ["mini", "/src/web"], hosts), "mini");
  assert.equal(callHost("newTargets", ["studio"], hosts), "studio");
  assert.equal(callHost("configSet", ["main", "burst.default", "studio"], hosts), "local"); // a value that happens to be a host's name
  assert.equal(callHost("init", ["My session@studio"], hosts), "studio");
});

test("what a host is asked carries its own ids, and local for itself", () => {
  assert.deepEqual(argsToHost("send", ["main@studio", "block:aa11@studio", "see block:bb22@studio"], "studio"), ["main", "block:aa11", "see block:bb22@studio"]);
  assert.deepEqual(argsToHost("transcriptSlice", ["block:aa11@studio", { after: "x" }], "studio"), ["block:aa11", { after: "x" }]);
  assert.deepEqual(argsToHost("burst", ["main@studio", { parent: "block:aa11@studio", task: "t" }], "studio"), ["main", { parent: "block:aa11", task: "t" }]);
  assert.deepEqual(argsToHost("openProjectLead", ["web@studio", "studio", "codex"], "studio"), ["web", "local", "codex"]);
  assert.deepEqual(argsToHost("projectConfigUpdate", ["web@studio", { name: "studio" }, "studio"], "studio"), ["web", { name: "studio" }, "local"]);
  assert.deepEqual(argsToHost("addProject", ["studio", "/src/web"], "studio"), ["local", "/src/web"]);
  assert.deepEqual(argsToHost("configSet", ["main@studio", "orchestrator", "block:aa11@studio", false], "studio"), ["main", "orchestrator", "block:aa11", false]);
  assert.deepEqual(argsToHost("init", ["My session@studio"], "studio"), ["My session"]);
  // Another host's suffix is not this host's to take off.
  assert.deepEqual(argsToHost("board", ["main@mini"], "studio"), ["main@mini"]);
});

test("round trip: what a host answered, asked back, is what it answered", () => {
  const home = fixtures.board(fixtures.portfolio[0]!.name);
  const stamped = resultFromHost("board", home, "studio") as EffortHome;
  const back = argsToHost("x", [stamped.name, stamped.blocks.map((b) => b.id), stamped.orchestrator], "studio");
  assert.deepEqual(back, [home.name, home.blocks.map((b) => b.id), home.orchestrator]);
});
