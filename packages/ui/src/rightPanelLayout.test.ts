import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHAT_COLUMN_MIN_WIDTH,
  createRightPanelOpenStore,
  readStoredRightPanelOpen,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_OPEN_STORAGE_KEY,
  rightPanelMaxWidth,
  rightPanelMode,
} from "./rightPanelLayout.ts";

const SIDEBAR = 256; // the sidebar's default width

test("EFT-319: the panel docks only when the chat keeps its minimum beside it, counting the sidebar", () => {
  // 1024 with the sidebar open leaves a 768 px row: the panel docks at its narrowest and the chat keeps its minimum.
  assert.equal(rightPanelMode(1024 - SIDEBAR), "inline");
  assert.ok(1024 - SIDEBAR - rightPanelMaxWidth(1024, 1024 - SIDEBAR) >= CHAT_COLUMN_MIN_WIDTH);
  // A wider sidebar (it resizes up to leave 640 px) leaves no room: the panel is a sheet rather than squeezing the chat.
  assert.equal(rightPanelMode(1024 - 384), "sheet");
  // 980 with the sidebar collapsed docks (the old viewport query made it a sheet whatever the sidebar did).
  assert.equal(rightPanelMode(980), "inline");
  // A phone or a narrow window gets the sheet.
  assert.equal(rightPanelMode(375), "sheet");
  assert.equal(rightPanelMode(RIGHT_PANEL_MIN_WIDTH + CHAT_COLUMN_MIN_WIDTH - 1), "sheet");
  assert.equal(rightPanelMode(RIGHT_PANEL_MIN_WIDTH + CHAT_COLUMN_MIN_WIDTH), "inline");
});

test("the docked panel's widest width leaves the chat its minimum and never goes under the panel's own", () => {
  assert.equal(rightPanelMaxWidth(1440, 1440 - SIDEBAR), 1440 - SIDEBAR - CHAT_COLUMN_MIN_WIDTH);
  assert.equal(rightPanelMaxWidth(1000), 700); // 70 % of the viewport before the row is measured
  assert.equal(rightPanelMaxWidth(800, 500), RIGHT_PANEL_MIN_WIDTH);
});

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), items };
}

test("EFT-320: the docked panel's open state is remembered across reloads", () => {
  const storage = memoryStorage();
  const page = createRightPanelOpenStore(storage);
  assert.equal(page.getSnapshot(), true, "open by default");
  let notified = 0;
  page.subscribe(() => notified++);
  page.setOpen(false);
  assert.equal(page.getSnapshot(), false);
  assert.equal(notified, 1);
  assert.equal(storage.items.get(RIGHT_PANEL_OPEN_STORAGE_KEY), "false");
  // The reload reads it back.
  assert.equal(createRightPanelOpenStore(storage).getSnapshot(), false);
  page.setOpen(true);
  assert.equal(createRightPanelOpenStore(storage).getSnapshot(), true);
});

test("a stored value that isn't true or false reads as the default, open", () => {
  assert.equal(readStoredRightPanelOpen(memoryStorage({ [RIGHT_PANEL_OPEN_STORAGE_KEY]: "{oops" })), true);
  assert.equal(readStoredRightPanelOpen(memoryStorage({ [RIGHT_PANEL_OPEN_STORAGE_KEY]: '"yes"' })), true);
  assert.equal(readStoredRightPanelOpen(undefined), true);
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const page = createRightPanelOpenStore(blocked);
  page.setOpen(false);
  assert.equal(page.getSnapshot(), false, "storage that refuses still holds the state for the page");
});
