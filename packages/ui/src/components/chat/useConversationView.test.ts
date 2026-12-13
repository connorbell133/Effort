import { test } from "node:test";
import assert from "node:assert/strict";
const deps = await Promise.all([import("react"), import("react-dom/server"), import("./useConversationView.ts")]).catch(error => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && /Cannot find package 'react(?:-dom)?'/.test(error.message)) return null;
  throw error;
});
test("terminal selection survives revisiting a block and is scoped to its window and effective successor", {
  skip: !deps && "requires mac-app dependencies",
}, () => {
  const [React, { renderToString }, { useConversationView }] = deps!;
  const windowA = new Set<string>(), windowB = new Set<string>();
  function read(block: string | null, views: Set<string>, choose?: boolean) {
    function Conversation() {
      const mode = useConversationView(block, views);
      if (choose !== undefined && mode.terminal !== choose) mode.select(choose);
      return mode.terminal ? "Terminal" : "Chat";
    }
    return renderToString(React.createElement(Conversation));
  }
  assert.equal(read("old", windowA, true), "Terminal");
  assert.equal(read("successor", windowA), "Chat");
  assert.equal(read("old", windowB), "Chat");
  assert.equal(read(null, windowA), "Chat");
  assert.equal(read("old", windowA), "Terminal");
  assert.equal(read("old", windowA, false), "Chat");
});
