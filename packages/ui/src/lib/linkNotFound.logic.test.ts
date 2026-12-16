import assert from "node:assert/strict";
import { test } from "node:test";
import { effortMissing, idHost, linkHost, parseProjectKey } from "./linkNotFound.logic.ts";

const portfolio = [
  { name: "Effort-lead-1", session: "Effort lead-1", host: "local" },
  { name: "Effort App", session: "Effort App", host: "local" },
  { name: "Board", session: "Board", host: "studio" },
];

test("a block link in a session that is not there is missing once the board fails and the portfolio says so (EFT-262)", () => {
  const failed = "no Rex session named NoSuchEffort";
  assert.equal(effortMissing("local", "NoSuchEffort", failed, portfolio), true);
  // Still loading: the board has not failed, or the portfolio has not answered. The skeleton stays for now.
  assert.equal(effortMissing("local", "NoSuchEffort", null, portfolio), false);
  assert.equal(effortMissing("local", "NoSuchEffort", failed, null), false);
  // An effort the host has, by config name or by session label, is never "missing": its board error shows instead.
  assert.equal(effortMissing("local", "Effort-lead-1", failed, portfolio), false);
  assert.equal(effortMissing("local", "Effort lead-1", failed, portfolio), false);
  // The same name on another host is not this link's effort.
  assert.equal(effortMissing("local", "Board", failed, portfolio), true);
  assert.equal(effortMissing("studio", "Board", failed, portfolio), false);
  // /settings/nope reaches the effort routes as host "settings": unknown, unless a connection really is named so.
  assert.equal(effortMissing("settings", "nope", "no Rex session named nope", portfolio), true);
  assert.equal(effortMissing("settings", "main", failed, [...portfolio, { name: "main", session: "main", host: "settings" }]), false);
});

test("a project link's key is the engine's [host, root] pair, anything else is not a project (EFT-263)", () => {
  assert.deepEqual(parseProjectKey('["local","/Users/me/Effort"]'), { host: "local", root: "/Users/me/Effort" });
  for (const key of ["garbage", "", "[]", '["local"]', '["local","/a","b"]', '[1,"/a"]', '["local",""]', '{"host":"local"}', "null"])
    assert.equal(parseProjectKey(key), null, key);
});

test("a link opens only when its host segment and its ids name the same host (EFT-317)", () => {
  const hosts = ["studio"];
  assert.equal(idHost("Effort App", hosts), "local");
  assert.equal(idHost("main@studio", hosts), "studio");
  assert.equal(idHost("block:ab12@studio", hosts), "studio");
  assert.equal(idHost("v1.2", null), "local"); // no suffix: This Mac's before the connections are known
  assert.equal(idHost("a@Not A Host", null), "local"); // no connection can be named so
  // A plain Rex session named with "@" and no such connection is This Mac's, as the gateway routes it.
  assert.equal(idHost("release@qa", hosts), "local");
  assert.equal(idHost("release@qa", null), null);
  assert.equal(linkHost("local", ["release@qa"], hosts), "ok");
  assert.equal(linkHost("local", ["release@qa"], null), "pending");
  assert.equal(linkHost("qa", ["release@qa"], hosts), "mismatch");
  assert.equal(linkHost("local", ["Effort App"], null), "ok");
  assert.equal(linkHost("local", ["Effort App", "block:ab12"], hosts), "ok");
  assert.equal(linkHost("local", ["v1.2", null], hosts), "ok");
  assert.equal(linkHost("studio", ["main@studio", "block:ab12@studio"], hosts), "ok");
  assert.equal(linkHost("studio", ["main@studio"], null), "pending");
  // This Mac's effort under another host's name: its page would read and act on This Mac.
  assert.equal(linkHost("otherhost", ["Effort App"], null), "mismatch");
  assert.equal(linkHost("studio", ["main"], hosts), "mismatch");
  assert.equal(linkHost("local", ["main@studio"], hosts), "mismatch");
  assert.equal(linkHost("studio", ["main@studio", "block:ab12"], hosts), "mismatch"); // This Mac's block in studio's effort
  assert.equal(linkHost("settings", ["nope"], hosts), "mismatch");
  // Segments no host can have.
  assert.equal(linkHost("LOCAL", ["Effort App"], hosts), "host");
  assert.equal(linkHost("Other Host", ["x@studio"], hosts), "host");
});

test("EFT-322: a missing effort is named as an effort, with its host, never as a session", async () => {
  const { sessionNotFoundCopy } = await import("./linkNotFound.logic.ts");
  const copy = sessionNotFoundCopy("studio", "path");
  assert.equal(copy.title, "No effort named “path”");
  assert.match(copy.description, /on “studio”/);
  assert.doesNotMatch(copy.title, /session/i);
  assert.match(sessionNotFoundCopy("local", "path").description, /on this Mac/);
  // /settings/nope is still a Settings section (EFT-263).
  assert.equal(sessionNotFoundCopy("settings", "nope").title, "No such settings section");
});

test("EFT-322: a project link that parses but names no known project says the project is unknown", async () => {
  const { projectNotFoundCopy } = await import("./linkNotFound.logic.ts");
  const copy = projectNotFoundCopy({ host: "local", root: "/nope" });
  assert.equal(copy.title, "Project not found");
  assert.match(copy.description, /No project at \/nope is known on this Mac/);
});
