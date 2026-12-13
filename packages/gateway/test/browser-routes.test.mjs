import assert from "node:assert/strict";
import { test } from "node:test";
import { browserCall, browserResult, canForwardBrowserCall, isBrowserMethod, isGlobalBrowserEdit } from "../src/browserRoutes.ts";

const hosts = ["studio", "laptop"];

test("public browser routes exclude desktop controls, host administration, and raw engine channels", () => {
  for (const name of ["setupStatus", "saveLinearKey", "openSetupTerminal", "linear-credential-changed",
    "terminal.live", "live", "approve", "terminal.approve", "key", "answerPrompt", "service.start",
    "checkout.touched", "call", "requestEngine", "hostSet", "dictate", "upload", "file", "readFile"]) {
    assert.equal(isBrowserMethod(name), false, name);
  }
  for (const name of ["board", "burst", "burstCheck", "operationLookup", "capture", "transcriptSlice",
    "send", "addNote", "settings", "projectConfig", "newEffort"]) assert.ok(isBrowserMethod(name), name);
  assert.equal(canForwardBrowserCall("newEffort"), false);
  assert.equal(canForwardBrowserCall("openProjectLead"), false);
  assert.equal(canForwardBrowserCall("projectConfigUpdate"), false);
  assert.equal(canForwardBrowserCall("burst"), true);
  assert.equal(isGlobalBrowserEdit("configSet", ["", "since_days", "10", true]), true);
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
  const binding = { block, session: "session:history", kind: "codex" };
  assert.deepEqual(browserCall("send", ["Board@studio", block, task, binding], hosts), {
    host: "studio",
    args: ["Board", "block:known", task, { ...binding, block: "block:known" }],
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
