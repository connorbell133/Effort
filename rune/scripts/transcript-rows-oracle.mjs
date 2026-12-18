// Exercise the production Electron row and upload projection using inert transcript fixtures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { deriveTimelineRows } from "../../packages/ui/src/components/chat/MessagesTimeline.logic.ts";
import { basename, isImageName, splitUploads } from "../../packages/ui/src/shared/attachments.ts";
import { actionTitle, reportPath } from "../../packages/ui/src/components/chat/ActionCards.logic.ts";
import { placeActions } from "../../packages/ui/src/shared/effortActions.logic.ts";

const fixture = JSON.parse(await readFile(new URL("../../tests/fixtures/rune/transcript-rows.json", import.meta.url), "utf8"));
const results = deriveTimelineRows(fixture.messages).map((row) => {
  if (row.kind !== "message") return { id: row.id, kind: row.kind };
  const { message } = row;
  const { presentation } = message;
  assert.deepEqual([row.groupedWithPrevious, row.groupedWithNext], presentation.groups, message.id);
  const result = { id: row.id, kind: message.role, groups: presentation.groups };
  if (message.role === "user") {
    const { text, paths } = splitUploads(message.text);
    const cards = paths.map((path) => {
      const name = basename(path).replace(/^\d{8}-\d{6}-(\d+-)?/, "");
      const type = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase() ?? null;
      return [name, type, isImageName(path)];
    });
    assert.equal(text, presentation.body, message.id);
    assert.deepEqual(cards, presentation.uploads, message.id);
    result.cards = cards;
  }
  return result;
});
const more = JSON.parse(await readFile(new URL("../../tests/fixtures/rune/transcript-kinds.json", import.meta.url), "utf8"));
const projected = deriveTimelineRows(more.messages.map((m) => m.role === "some.future.kind" ? { ...m, role: "raw" } : m));
const kinds = projected.map((r) => r.kind === "message" ? r.message.role : r.kind === "work" ? "tool" : r.kind);
assert.deepEqual(kinds, more.rowKinds);
const [send, done] = more.messages[8].tool.actions;
assert.equal(actionTitle(send), "Sent");
assert.equal(actionTitle(done, true), "Reported done");
assert.equal(reportPath(done), "/synthetic/report.md");
const { messages, board, partialIds } = more.placement;
const placed = placeActions(messages, board.actions, board.orchestrator, true, false, board.notices);
assert.deepEqual(placed.map((r) => r.id), partialIds);
assert.equal(placed[1].tool.actions[0].text, "Inside overlapping calls");
assert.equal(placed[2].tool.actions, undefined);
console.log(JSON.stringify({ rows: results, kinds, placedIds: partialIds }, null, 2));
