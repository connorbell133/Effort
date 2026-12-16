import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHAT_COLUMN_MIN_WIDTH_REM,
  createRightPanelOpenStore,
  readStoredRightPanelOpen,
  RIGHT_PANEL_MIN_WIDTH_REM,
  RIGHT_PANEL_OPEN_STORAGE_KEY,
  rightPanelMinWidth,
  rightPanelMaxWidth,
  rightPanelMode,
} from "./rightPanelLayout.ts";

const SIDEBAR = 256; // the sidebar's default width (16rem)
// At the default text size (16 px to the rem).
const RIGHT_PANEL_MIN_WIDTH = RIGHT_PANEL_MIN_WIDTH_REM * 16;
const CHAT_COLUMN_MIN_WIDTH = CHAT_COLUMN_MIN_WIDTH_REM * 16;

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

test("EFT-340: at 200 % text the widths double with it, as a narrower window would", () => {
  assert.equal(rightPanelMinWidth(), 320);
  assert.equal(rightPanelMinWidth(32), 640);
  // 1440 px with the sidebar (16rem, 512 px at 32 px) leaves a 928 px row: room for the panel at the default text
  // size, not at 200 %, where the panel's tabs and the chat's header would not fit beside each other.
  assert.equal(rightPanelMode(1440 - 512), "inline");
  assert.equal(rightPanelMode(1440 - 512, 32), "sheet");
  assert.equal(rightPanelMode(1520, 32), "inline");
  assert.equal(rightPanelMaxWidth(2400, 2000, 32), 2000 - CHAT_COLUMN_MIN_WIDTH * 2);
  assert.equal(rightPanelMaxWidth(1600, 1200, 32), 640, "never under the panel's own minimum at that size");
});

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

test("EFT-342: another tab's change to the stored state reaches this page", () => {
  const storage = memoryStorage();
  type Listener = (event: { key: string | null; newValue: string | null }) => void;
  const listeners = new Set<Listener>();
  const events = {
    addEventListener: (_type: "storage", listener: Listener) => void listeners.add(listener),
    removeEventListener: (_type: "storage", listener: Listener) => void listeners.delete(listener),
  };
  const page = createRightPanelOpenStore(storage, events);
  let notified = 0;
  const stop = page.subscribe(() => notified++);
  assert.equal(listeners.size, 1, "listens while subscribed");
  // The other tab closes its panel: the shared storage changes, then this window hears of it.
  storage.setItem(RIGHT_PANEL_OPEN_STORAGE_KEY, "false");
  for (const listener of listeners) listener({ key: RIGHT_PANEL_OPEN_STORAGE_KEY, newValue: "false" });
  assert.equal(page.getSnapshot(), false);
  assert.equal(notified, 1);
  // Another key changes nothing.
  for (const listener of listeners) listener({ key: "rex-effort:sidebar", newValue: "x" });
  assert.equal(notified, 1);
  // Storage cleared elsewhere: back to the default.
  storage.items.clear();
  for (const listener of listeners) listener({ key: null, newValue: null });
  assert.equal(page.getSnapshot(), true);
  stop();
  assert.equal(listeners.size, 0, "stops listening when nobody reads it");
  // A change while nobody listened is read on the next subscribe.
  storage.setItem(RIGHT_PANEL_OPEN_STORAGE_KEY, "false");
  page.subscribe(() => {});
  assert.equal(page.getSnapshot(), false);
});
