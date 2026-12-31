import assert from "node:assert/strict";
import { test } from "node:test";
import { browserCall, browserLocalOnly, browserResult, browserUnsupported, canForwardBrowserCall, isBrowserMethod, isBrowserWrite, isGlobalBrowserEdit } from "../src/browserRoutes.ts";
import { isBridgeMethod } from "../src/namedMethods.ts";
import { readFileSync } from "node:fs";

const hosts = ["studio", "laptop"];

test("public browser routes exclude desktop controls, host administration, and raw engine channels", () => {
  for (const name of ["saveLinearKey", "openSetupTerminal", "linear-credential-changed",
    "terminal.live", "live", "approve", "terminal.approve", "key", "answerPrompt", "service.start",
    "checkout.touched", "diff", "block.diff", "run", "runReceipt", "window.run", "call", "caller.resolve", "requestEngine", "hostSet", "dictate", "upload", "file", "readFile",
    "privateProjectInspect", "privateProjectLeadOpen", "privateProvisioningLookup"]) {
    assert.equal(isBrowserMethod(name), false, name);
  }
  for (const name of ["board", "burst", "burstCheck", "operationLookup", "capture", "transcriptSlice",
    "send", "addNote", "settings", "projectConfig", "newEffort", "setupStatus"]) assert.ok(isBrowserMethod(name), name);
  assert.equal(canForwardBrowserCall("newEffort"), false);
  assert.equal(canForwardBrowserCall("openProjectLead"), false);
  assert.equal(canForwardBrowserCall("projectConfigUpdate"), false);
  assert.equal(canForwardBrowserCall("burst"), true);
  assert.equal(isGlobalBrowserEdit("configSet", ["", "since_days", "10", true]), true);
});

const namedMethods = [...readFileSync(new URL("../src/namedMethods.ts", import.meta.url), "utf8")
  .matchAll(/"([\w-]+)"/g)].map(match => match[1]).filter(isBridgeMethod);

test("every named bridge method is either a browser route or deliberately unsupported", () => {
  assert.ok(namedMethods.length > 60);
  for (const name of namedMethods) {
    assert.notEqual(isBrowserMethod(name), browserUnsupported.has(name), name);
  }
  for (const name of browserUnsupported) assert.ok(isBridgeMethod(name), name);
});

test("the browser is not offered terminal keys, uploads, Open in Rex or Doctor (the UI hides or explains them)", () => {
  for (const name of ["key", "upload", "openInRex", "reopen", "doctor"]) {
    assert.ok(browserUnsupported.has(name), name);
    assert.equal(isBrowserMethod(name), false, name);
  }
});

test("the Team Lead page and Setup guide have browser routes", () => {
  for (const name of ["projectProvider", "openProjectLead", "leadBinding", "transcriptSlice", "send", "setupStatus"])
    assert.ok(isBrowserMethod(name), name);
  for (const name of ["dictate", "dictation", "dictationModels", "saveLinearKey", "openSetupTerminal"])
    assert.ok(browserUnsupported.has(name), name);
  const project = '["local","/work"]';
  assert.deepEqual(browserCall("projectProvider", ["Board"], hosts), { host: "local", args: ["Board"] });
  assert.deepEqual(browserCall("leadBinding", ["Board", "block:lead", project], hosts), {
    host: "local", args: ["Board", "block:lead", project],
  });
  assert.deepEqual(browserCall("setupStatus", [], hosts), { host: "local", args: [] });
  assert.deepEqual(browserCall("setupStatus", [true, "local"], hosts), { host: "local", args: [true, "local"] });
  for (const name of ["projectProvider", "leadBinding", "setupStatus"]) {
    assert.equal(canForwardBrowserCall(name), false, name);
    assert.equal(isBrowserWrite(name), false, name);
  }
  assert.throws(() => browserCall("projectProvider", ["Board@studio"], hosts), /local host/);
  assert.throws(() => browserCall("leadBinding", ["Board@studio", "block:lead@studio", project], hosts), /local host/);
  assert.throws(() => browserCall("setupStatus", [true, "studio"], hosts), /local host/);
  assert.throws(() => browserCall("leadBinding", ["Board", "/tmp/file", project], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("leadBinding", ["Board", "block:lead"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("leadBinding", ["Board", "block:lead", 7], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("setupStatus", ["yes"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("projectProvider", ["Board", "extra"], hosts), /Invalid parameters/);
});

test("only selected identities direct or transform a host-qualified request", () => {
  const task = "block:note@laptop";
  const options = { task, repo: "path@studio", parent: "block:lead@studio", after: "Original queue name" };
  assert.deepEqual(browserCall("burst", ["Board@studio", options], hosts), {
    host: "studio",
    args: ["Board", { ...options, parent: "block:lead" }],
  });
  assert.deepEqual(browserCall("addNote", ["Board", "block:new@studio"], hosts), {
    host: "local",
    args: ["Board", "block:new@studio"],
  });
  const block = "block:known@studio";
  const binding = { effort: "Board@studio", project: '["studio","/work@studio"]', block, session: "session:history", kind: "codex" };
  assert.deepEqual(browserCall("send", ["Board@studio", block, task, binding], hosts), {
    host: "studio",
    args: ["Board", "block:known", task, { ...binding, effort: "Board", project: '["local","/work@studio"]', block: "block:known" }],
  });
  assert.throws(() => browserCall("send", ["Board@studio", "block:known@laptop", "message"], hosts), /more than one host/);
  assert.throws(() => browserCall("send", ["Board", block, "message"], hosts), /more than one host/);
  assert.throws(() => browserCall("board", ["Board@missing"], hosts), /No connection named missing/);
  assert.throws(() => browserCall("openProjectLead", ["Board@studio", "studio"], hosts), /local host/);
  assert.throws(() => browserCall("configSet", ["Board@studio", "since_days", "2", true], hosts), /global settings/);
  assert.deepEqual(browserCall("settings", ["", true], hosts), { host: "local", args: ["", true] });
});

test("permit expected selectors and reject additional arguments and object fields", () => {
  assert.throws(() => browserCall("operationLookup", ["Board", "req/other"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("capture", ["/tmp/file"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("board", ["Board", "unexpected"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("burst", ["Board", { task: "brief", callerBlock: "block:private" }], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("send", ["Board", "block:known", "message", { block: "block:different" }], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("transcriptSlice", ["block:known", { limit: 25, path: "/tmp/file" }], hosts), /Invalid parameters/);
  const patch = JSON.parse('{"__proto__":{"arbitrary":true}}');
  assert.throws(() => browserCall("configPatch", ["Board", "since_days", patch], hosts), /Invalid parameters/);
});

test("peer history qualifies only its binding and leaves author text untouched", () => {
  const transcript = { binding: { block: "block:agent", session: "session:fixture", kind: "codex" },
    messages: [{ text: "block:looks-like-an-id" }] };
  assert.deepEqual(browserResult("transcriptSlice", transcript, "studio"), {
    ...transcript,
    binding: { ...transcript.binding, block: "block:agent@studio" },
  });
  assert.equal(browserResult("capture", "block:looks-like-an-id", "studio"), "block:looks-like-an-id");
});

test("scoped block reads keep the effort and block on the same host", () => {
  const local = { block: "block:agent", effort: "Board" };
  const remote = { block: "block:agent@studio", effort: "Board@studio" };
  for (const [method, extra] of [["capture", []], ["transcriptSlice", [{ limit: 20 }]]]) {
    assert.deepEqual(browserCall(method, [local, ...extra], hosts), { host: "local", args: [local, ...extra] });
    assert.deepEqual(browserCall(method, [remote, ...extra], hosts), { host: "studio", args: [local, ...extra] });
    for (const target of [
      { block: remote.block, effort: local.effort },
      { block: local.block, effort: remote.effort },
      { block: remote.block, effort: "Board@laptop" },
    ]) {
      assert.throws(() => browserCall(method, [target, ...extra], hosts), /more than one host/);
    }
  }
  assert.deepEqual(browserCall("capture", ["block:agent@studio"], hosts), {
    host: "studio", args: ["block:agent"],
  });
  assert.throws(() => browserCall("capture", [{ ...remote, path: "/tmp/file" }], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("capture", [{ ...remote, effort: "/tmp/settings.json" }], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("transcriptSlice", [remote, { path: "/tmp/log" }], hosts), /Invalid parameters/);
});

test("send preserves lead and terminal bindings and checks both target identities", () => {
  const target = { effort: "Board", block: "block:known", project: '["local","/work"]' };
  const send = binding => browserCall("send", [target.effort, target.block, "hello", binding], hosts);
  const codex = { ...target, kind: "codex", session: "thread@studio" };
  for (const binding of [codex, { ...codex, terminal: true }, { ...codex, kind: "claude" }, { ...target, kind: "opencode" }])
    assert.deepEqual(send(binding).args[3], binding);
  for (const overrides of [{ effort: "Other" }, { block: "block:other" }, { project: null }, { kind: "unsupported" },
    { kind: "opencode" }, { terminal: false }, { kind: "claude", terminal: true }, { unknown: true }])
    assert.throws(() => send({ ...codex, ...overrides }), /Invalid parameters/);
  assert.throws(() => send({ ...codex, effort: "Board@studio" }), /more than one host/);
});


test("browser cleanup preserves confirmation tokens and requires exact selections", () => {
  const selection = { id: "a".repeat(64), fingerprint: "b".repeat(64) };
  const skip = ["/work@studio/keep"];
  assert.deepEqual(browserCall("upkeepPreview", ["Board@studio", "sweep", skip], hosts), {
    host: "studio", args: ["Board", "sweep", skip],
  });
  assert.deepEqual(browserCall("upkeepApply", ["Board@studio", "sweep", [selection], skip], hosts), {
    host: "studio", args: ["Board", "sweep", [selection], skip],
  });
  // The one block a retire is for, on this host: the router refuses it for another (apps/desktop hosts.test.ts).
  assert.deepEqual(browserCall("upkeepPreview", ["Board", "retire", [], "block:known"], hosts), {
    host: "local", args: ["Board", "retire", [], "block:known"],
  });
  assert.deepEqual(browserCall("upkeepApply", ["Board", "retire", [selection], [], "block:known"], hosts), {
    host: "local", args: ["Board", "retire", [selection], [], "block:known"],
  });
  assert.throws(() => browserCall("upkeepApply", ["Board@studio", "retire", [selection], [], "block:known@laptop"], hosts), /more than one host/);
  assert.throws(() => browserCall("upkeepPreview", ["Board", "sweep", [], "block:known"], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("upkeepPreview", ["Board", "retire", [], null], hosts), /Invalid parameters/);
  assert.deepEqual(browserCall("closeBlock", ["Board@studio", "block:known@studio"], hosts), {
    host: "studio", args: ["Board", "block:known"],
  });
  assert.throws(() => browserCall("closeBlock", ["Board@studio", "block:known@laptop"], hosts), /more than one host/);
  assert.throws(() => browserCall("upkeepApply", ["Board", "sweep", []], hosts), /Confirm a current cleanup preview/);
  assert.throws(() => browserCall("upkeepApply", ["Board", "sweep", [selection, selection]], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("upkeepApply", ["Board", "sweep", [{ ...selection, block: "block:known" }]], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("upkeepPreview", ["Board", "delete", skip], hosts), /Invalid parameters/);
  assert.throws(() => browserCall("upkeepPreview", ["Board", "close", ["invalid\0path"]], hosts), /Invalid parameters/);
  for (const legacy of ["sweep", "retire", "closeEffort"]) {
    assert.deepEqual(browserCall(legacy, ["Board", true], hosts), { host: "local", args: ["Board", true] });
    assert.throws(() => browserCall(legacy, ["Board", false], hosts), /confirm a new cleanup preview/);
  }
  assert.equal(isBrowserWrite("upkeepPreview"), false);
  assert.equal(isBrowserWrite("upkeepApply"), true);
  assert.equal(isBrowserWrite("closeBlock"), true);
});

test("/bridge/info's localOnly is exactly what a browser cannot call for a connection (EFT-326)", () => {
  // The UI hides a connection's Setup from this list, so it must be the list routing refuses.
  assert.ok(browserLocalOnly.includes("setupStatus"));
  for (const name of namedMethods.filter(isBrowserMethod))
    assert.equal(browserLocalOnly.includes(name), !canForwardBrowserCall(name), name);
  assert.match(readFileSync(new URL("../src/standalone.ts", import.meta.url), "utf8"), /info: \{[^}]*localOnly: browserLocalOnly/);
});

test("every refusal of a caller's arguments is a bad request, answered 400 rather than 500 (EFT-332)", async () => {
  const { isBadRequest } = await import("../src/badRequest.ts");
  const { isNotFound } = await import("../src/notFound.ts");
  const refused = (method, args) => {
    try { browserCall(method, args, hosts); } catch (error) { return error; }
    assert.fail(method + " " + JSON.stringify(args) + " was accepted");
  };
  for (const [method, args] of [["board", []], ["board", [42]], ["configSet", [null, null, null]], ["notes", ["../../etc"]],
    ["transcriptSlice", ["Board", "block:nope", -1, 1e12]], ["leadBinding", ["Board", "/tmp/file", "x"]],
    ["board", ["Board@studio", "unexpected"]]]) {
    const error = refused(method, args);
    assert.equal(isBadRequest(error), true, method + " " + JSON.stringify(args) + ": " + error);
    assert.equal(error.code, "invalid_request");
  }
  // A host this gateway has no connection to is a stale link: not found, like a missing session.
  assert.equal(isNotFound(refused("board", ["Board@nowhere"])), true);
});
