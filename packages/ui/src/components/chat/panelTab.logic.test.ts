import assert from "node:assert/strict";
import { test } from "node:test";
import { openTab, storedPick } from "./panelTab.logic.ts";

test("openTab: Session by default; the effort's pick, a link's tab, a closed block's Changes and a file come first", () => {
  const base = { file: false, initialTab: undefined, closed: false, stored: null, reads: { session: true, changes: true } };
  assert.equal(openTab(base), "session");
  assert.equal(openTab({ ...base, stored: "inbox" }), "inbox");
  assert.equal(openTab({ ...base, stored: "not-a-tab" }), "session");
  assert.equal(openTab({ ...base, stored: "inbox", closed: true }), "changes");
  assert.equal(openTab({ ...base, stored: "inbox", initialTab: "changes" }), "changes");
  assert.equal(openTab({ ...base, stored: "inbox", initialTab: "changes", file: true }), "file");
});

test("openTab: a client that cannot read sessions or diffs (a browser on the gateway) never opens on those tabs (EFT-279)", () => {
  const browser = { file: false, initialTab: undefined, closed: false, stored: null, reads: { session: false, changes: false } };
  assert.equal(openTab(browser), "inbox");
  assert.equal(openTab({ ...browser, stored: "session" }), "inbox");
  assert.equal(openTab({ ...browser, stored: "work" }), "work");
  assert.equal(openTab({ ...browser, closed: true, stored: "bursts" }), "bursts");
  assert.equal(openTab({ ...browser, initialTab: "changes" }), "inbox");
  assert.equal(openTab({ ...browser, reads: { session: true, changes: false }, closed: true }), "session");
});

test("storedPick: effort tabs and Session are kept, a block's Changes and a file are not", () => {
  assert.deepEqual(["session", "inbox", "work", "blocks", "bursts"].map((t) => storedPick(t as never)), ["session", "inbox", "work", "blocks", "bursts"]);
  assert.equal(storedPick("changes"), null);
  assert.equal(storedPick("file"), null);
});
