import assert from "node:assert/strict";
import { test } from "node:test";
import { openTab } from "./panelTab.logic.ts";

const deps = await Promise.all([import("react"), import("react-dom/server"), import("./usePanelTab.ts")]).catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && /Cannot find package 'react(?:-dom)?'/.test(error.message)) return null;
  throw error;
});

test("opening the same report again from Inbox explicitly selects File without changing its URL key", {
  skip: !deps && "needs mac-app's node_modules",
}, () => {
  const [{ createElement }, { renderToString }, { usePanelTab }] = deps!;
  const file = "/reports/done.md";
  const key = `effort\narchived-block\n\n${file}`;
  const selections: string[] = [];
  const opened: Array<[string, string | undefined]> = [];
  let step = 0;
  function Panel() {
    const panel = usePanelTab(key, openTab({ file: true, initialTab: undefined, closed: true, stored: "inbox", reads: { session: true, changes: true } }),
      (path, block) => opened.push([path, block]));
    selections.push(panel.active);
    switch (step++) {
      case 0: panel.openFile(file, "archived-block"); break;
      case 1: panel.select("inbox"); break;
      case 2: panel.openFile(file, "archived-block"); break; // View report again.
      case 3: panel.select("inbox"); break;
      case 4: panel.openFile(file, "archived-block"); break; // The file chip uses the same panel action.
    }
    return null;
  }
  renderToString(createElement(Panel));
  assert.deepEqual(selections, ["file", "file", "inbox", "file", "inbox", "file"]);
  assert.deepEqual(opened, Array.from({ length: 3 }, () => [file, "archived-block"]));
});
