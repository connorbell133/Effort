// Exercise the production Electron row and upload projection using inert transcript fixtures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { deriveTimelineRows } from "../../packages/ui/src/components/chat/MessagesTimeline.logic.ts";
import { basename, isImageName, splitUploads } from "../../packages/ui/src/shared/attachments.ts";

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
console.log(JSON.stringify(results, null, 2));
