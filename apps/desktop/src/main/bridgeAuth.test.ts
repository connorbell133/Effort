import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { authorized, bridgeNames, createPassword, readPassword, removePassword, sessionToken, watchedPassword } from "./bridgeAuth.ts";

test("the bridge password is made at random, kept for its owner only, and an environment value comes first", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-password-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sub", "bridge-password");
  assert.equal(readPassword(file, ""), null);
  const made = createPassword(file);
  assert.match(made, /^[\w-]{32}$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readPassword(file, ""), made);
  assert.notEqual(createPassword(file), made);
  assert.equal(readPassword(file, " from-env "), "from-env");
  removePassword(file);
  assert.equal(readPassword(file, ""), null);
  removePassword(file); // none to remove: fine
});

test("a changed password file is read again", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-password-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "bridge-password");
  const saved = process.env.REX_EFFORT_BRIDGE_PASSWORD;
  delete process.env.REX_EFFORT_BRIDGE_PASSWORD;
  t.after(() => { if (saved !== undefined) process.env.REX_EFFORT_BRIDGE_PASSWORD = saved; });
  const password = watchedPassword(file);
  assert.equal(password(), null);
  writeFileSync(file, "one\n");
  utimesSync(file, 1000, 1000);
  assert.equal(password(), "one");
  writeFileSync(file, "two\n");
  utimesSync(file, 2000, 2000);
  assert.equal(password(), "two");
  rmSync(file);
  assert.equal(password(), null);
});

test("a request is let in by the password itself or a signed-in browser's cookie", () => {
  assert.equal(authorized({ authorization: "Bearer s3cret" }, "s3cret"), true);
  assert.equal(authorized({ authorization: "Bearer s3cre" }, "s3cret"), false);
  assert.equal(authorized({ authorization: "Basic s3cret" }, "s3cret"), false);
  assert.equal(authorized({}, "s3cret"), false);
  assert.equal(authorized({ cookie: `a=b; effort_session=${sessionToken("s3cret")}` }, "s3cret"), true);
  assert.equal(authorized({ cookie: `effort_session=${sessionToken("other")}` }, "s3cret"), false);
  assert.equal(authorized({ cookie: "effort_session=s3cret" }, "s3cret"), false); // the cookie never holds the password
  // A wrong Authorization is not rescued by a good cookie: one way in per request.
  assert.equal(authorized({ authorization: "Bearer wrong", cookie: `effort_session=${sessionToken("s3cret")}` }, "s3cret"), false);
});

test("bridgeNames keeps host names and names under a domain, and nothing else", () => {
  assert.deepEqual(bridgeNames(["Effort.Example.com", "*.pods.example.com", "http://x.com", "a b", "*", 5, ""]), ["effort.example.com", "*.pods.example.com"]);
  assert.deepEqual(bridgeNames("effort.example.com"), []);
  assert.deepEqual(bridgeNames(undefined), []);
});
