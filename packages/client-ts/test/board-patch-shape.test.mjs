import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const { events } = JSON.parse(readFileSync(path("../../../engine/protocol/board-stream-v1.fixtures.json"), "utf8"));

test("the public patch type accepts the portable stream and exposes typed row changes", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-board-patch-shape-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const consumer = join(dir, "consumer.mts");
  const patches = events.flatMap(step => step.message ? [step.message.patch] : []);
  writeFileSync(consumer, `
    import type { BoardPatch, BoardSummary, Patch } from ${JSON.stringify(path("../dist/index.js"))};

    ${patches.map(patch => `(${JSON.stringify(patch)} satisfies Patch);`).join("\n")}

    declare const patch: Patch;
    if ("summary" in patch) {
      const name: string = patch.summary.name;
      const watermark: number | undefined = patch.boardRevision?.sequence;
      const activityId: string | undefined = patch.summary.activity?.[0]?.id;
    } else if ("home" in patch) {
      const session: string = patch.home.session;
    } else if ("prs" in patch) {
      const number: number | undefined = patch.prs[0]?.n;
    } else if ("block" in patch) {
      const placed: boolean | undefined = patch.fields.placed;
      const checkout: string | null | undefined = patch.fields.checkout;
      const extension: unknown = patch.fields.futureField;
    } else if ("fields" in patch) {
      const itemId: string | undefined = patch.fields.inbox?.[0]?.id;
      const extension: unknown = patch.fields.futureField;
    }

    type BlockDelta = Extract<BoardPatch, { block: string }>;
    // @ts-expect-error A present block role uses the same non-nullable type as a full block.
    const invalidBlock: BlockDelta = { effort: "Shared", block: "block:worker", fields: { role: null } };
    // @ts-expect-error PR list replacements require full rows, including repo and n.
    const invalidPr: Patch = { effort: "Shared", prs: [{ state: "open" }] };
    // @ts-expect-error Board field replacements require the same row identities as full Boards.
    const invalidInbox: Patch = { effort: "Shared", fields: { inbox: [{ kind: "done", block: null, title: "Done", text: "" }] } };
    // @ts-expect-error Streamed home replacements are complete Boards.
    const invalidHome: Patch = { effort: "Shared", home: { name: "Shared" } };
    // @ts-expect-error A patch has exactly one variant body.
    const invalidMixed: Patch = { effort: "Shared", fields: {}, prs: [] };
    declare const summary: BoardSummary;
    // @ts-expect-error Summary pushes use the summary's scope.
    const invalidMixedSummary: Patch = { summary, effort: "Shared", fields: {} };
    // @ts-expect-error The summary variant carries a complete portfolio row.
    const invalidSummary: Patch = { summary: { name: "Shared" } };
  `);
  execFileSync(path("../node_modules/.bin/tsc"), [
    "--noEmit", "--strict", "--target", "ES2022", "--module", "NodeNext", consumer,
  ], { cwd: dir, stdio: "inherit" });
});
