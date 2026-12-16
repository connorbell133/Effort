import assert from "node:assert/strict";
import { test } from "node:test";
import { effortMissing, parseProjectKey } from "./linkNotFound.logic.ts";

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

test("EFT-322: a link to a host this app has no connection to says the host is unknown, not a session", async () => {
  const { sessionNotFoundCopy } = await import("./linkNotFound.logic.ts");
  // /nonexistent/path/zzz: host "nonexistent", effort "path", block "zzz".
  const copy = sessionNotFoundCopy("nonexistent", "path", ["studio"]);
  assert.equal(copy.title, "No host named “nonexistent”");
  assert.doesNotMatch(copy.description, /session named path/);
  assert.equal(copy.action?.to, "/settings/connections");
  // While the connections load, the host is not judged unknown yet.
  assert.equal(sessionNotFoundCopy("nonexistent", "path", null).title, "No effort named “path”");
  // A known host, or this Mac: the effort is what's missing, named as an effort.
  assert.equal(sessionNotFoundCopy("studio", "path", ["studio"]).title, "No effort named “path”");
  assert.match(sessionNotFoundCopy("local", "path", []).description, /on this Mac/);
  // /settings/nope is still a Settings section, unless a connection is named "settings".
  assert.equal(sessionNotFoundCopy("settings", "nope", []).title, "No such settings section");
  assert.equal(sessionNotFoundCopy("settings", "nope", ["settings"]).title, "No effort named “nope”");
});

test("EFT-322: a project link that parses but names no known project says the project is unknown", async () => {
  const { projectNotFoundCopy } = await import("./linkNotFound.logic.ts");
  const copy = projectNotFoundCopy({ host: "local", root: "/nope" });
  assert.equal(copy.title, "Project not found");
  assert.match(copy.description, /No project at \/nope is known on this Mac/);
});
