import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const fixtures = JSON.parse(readFileSync(path("../../../engine/protocol/board-v1.fixtures.json"), "utf8"));

test("the public Board type describes the portable snapshots and their row fields", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-board-shape-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const consumer = join(dir, "consumer.mts");
  writeFileSync(consumer, `
    import type { Client, EngineResult } from ${JSON.stringify(path("../dist/index.js"))};
    type Board = EngineResult<"board">;

    ${fixtures.accepted.map(({ reply }) => `(${JSON.stringify(reply.result)} satisfies Board);`).join("\n")}

    declare const client: Client;
    const board = await client.requestEngine("board", { effort: "Fixture" });
    const blockId: string = board.blocks[0]!.id;
    const promptKey: string | undefined = board.inbox[0]!.prompt?.choices[0]?.keys[0];
    const prNumber: number = board.prs[0]!.n;
    const ticketParent: string | null = board.tickets[0]!.parent;
    const checkoutPath: string | undefined = board.checkouts?.[0]?.path;
    const queueIdentity: string | undefined = board.queue?.[0]?.identity;
    const actionBlock: string | undefined = board.actions?.[0]?.block;
    const futureField: unknown = board.blocks[0]!.futureBlockField;

    const { id, ...missingBlockId } = board.blocks[0]!;
    // @ts-expect-error A board block requires a Rex block ID.
    const invalidBlock: Board["blocks"][number] = missingBlockId;
    // @ts-expect-error A missing queue mutation identity is expressed by omission.
    const invalidQueueEntry: NonNullable<Board["queue"]>[number] = { ...board.queue![0]!, identity: null };
  `);
  execFileSync(path("../node_modules/.bin/tsc"), [
    "--noEmit", "--strict", "--target", "ES2022", "--module", "NodeNext", consumer,
  ], { cwd: dir, stdio: "inherit" });
});
