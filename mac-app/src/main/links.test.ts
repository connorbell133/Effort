import assert from "node:assert/strict";
import { test } from "node:test";
import { isAppUrl, isExternalUrl } from "./links.ts";

test("isAppUrl keeps the app's own page and nothing else", () => {
  assert.ok(isAppUrl("http://localhost:5190/local/Mac%20app", "http://localhost:5190/"));
  assert.ok(!isAppUrl("http://localhost:5191/", "http://localhost:5190/"));
  assert.ok(!isAppUrl("https://github.com/x/y/pull/1", "http://localhost:5190/"));
  assert.ok(isAppUrl("file:///app/out/renderer/index.html#/settings", "file:///app/out/renderer/index.html"));
  assert.ok(!isAppUrl("file:///etc/passwd", "file:///app/out/renderer/index.html"));
  assert.ok(!isAppUrl("not a url", "http://localhost:5190/"));
});

test("isExternalUrl allows http(s) and mailto only", () => {
  assert.ok(isExternalUrl("https://github.com/x/y/pull/1"));
  assert.ok(isExternalUrl("http://example.com"));
  assert.ok(isExternalUrl("mailto:a@b.c"));
  assert.ok(!isExternalUrl("file:///etc/passwd"));
  assert.ok(!isExternalUrl("javascript:alert(1)"));
  assert.ok(!isExternalUrl("x-apple.systempreferences:"));
});
