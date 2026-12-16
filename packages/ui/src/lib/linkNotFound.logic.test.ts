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
  assert.equal(idHost("Effort App"), "local");
  assert.equal(idHost("main@studio"), "studio");
  assert.equal(idHost("block:ab12@studio"), "studio");
  assert.equal(idHost("v1.2"), "local");
  assert.equal(idHost("a@Not A Host"), "local"); // no connection can be named so: the gateway reads it as local too
  assert.equal(linkHost("local", ["Effort App"]), "ok");
  assert.equal(linkHost("local", ["Effort App", "block:ab12"]), "ok");
  assert.equal(linkHost("local", ["v1.2", null]), "ok");
  assert.equal(linkHost("studio", ["main@studio", "block:ab12@studio"]), "ok");
  // This Mac's effort under another host's name: its page would read and act on This Mac.
  assert.equal(linkHost("otherhost", ["Effort App"]), "mismatch");
  assert.equal(linkHost("studio", ["main"]), "mismatch");
  assert.equal(linkHost("local", ["main@studio"]), "mismatch");
  assert.equal(linkHost("studio", ["main@studio", "block:ab12"]), "mismatch"); // a block of This Mac in studio's effort
  assert.equal(linkHost("settings", ["nope"]), "mismatch");
  // Segments no host can have.
  assert.equal(linkHost("LOCAL", ["Effort App"]), "host");
  assert.equal(linkHost("Other Host", ["x@studio"]), "host");
});
