import assert from "node:assert/strict";
import { test } from "node:test";
import { burstRequestKey, burstRequestStore } from "./burstRecovery.ts";

test("a reopened effort retains its original request ID until that request is cleared", () => {
  const contents = new Map<string, string>();
  const storage = {
    getItem: (key: string) => contents.get(key) ?? null,
    setItem: (key: string, value: string) => { contents.set(key, value); },
    removeItem: (key: string) => { contents.delete(key); },
  };
  const firstWindow = burstRequestStore(() => storage, () => {});
  assert.equal(firstWindow.reserve("Build@studio", "request-first"), true);
  assert.deepEqual([...contents], [[burstRequestKey("Build@studio"), "request-first"]]);

  const reopened = burstRequestStore(() => storage, () => {});
  assert.equal(reopened.get("Build@studio"), "request-first");
  assert.equal(reopened.get("Build"), null);
  assert.equal(reopened.get("Build@laptop"), null);
  assert.equal(reopened.reserve("Build@studio", "request-other"), false);
  reopened.clear("Build@studio", "request-other");
  assert.equal(reopened.get("Build@studio"), "request-first");
  reopened.clear("Build@studio", "request-first");
  assert.equal(firstWindow.get("Build@studio"), null);
});

test("a browser without storage still clears only the current request in this window", () => {
  const window = burstRequestStore(() => { throw Error("Storage is unavailable"); }, () => {});
  assert.equal(window.reserve("Build", "request-first"), true);
  assert.equal(window.get("Build"), "request-first");
  window.clear("Build", "request-other");
  assert.equal(window.get("Build"), "request-first");
  window.clear("Build", "request-first");
  assert.equal(window.get("Build"), null);
});
