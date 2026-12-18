// Private desktop platform adapter. The native shell supplies a fresh Board read from its local
// owner connection; the shared desktop action retains the layout and client-selection semantics.
import { cli } from "../../../apps/desktop/src/main/cli.ts";
import { openInRex } from "../../../apps/desktop/src/main/openInRex.ts";

export interface WorkerTarget {
  host: string;
  effort: string;
  block: string;
}

// The Board's owner-provided identity and rows. No worker names or session labels identify a target.
export interface BoardIdentity {
  host: string;
  name: string;
  blocks: { id: string }[];
}

type ReadBoard = (effort: string) => Promise<BoardIdentity>;

export async function openWorkerInRex(target: WorkerTarget, readBoard: ReadBoard, run = cli) {
  if (target.host !== "local") throw Error("Open in Rex is available on This Mac only.");
  if (typeof target.effort !== "string" || !/^[^/\\\0-][^/\\\0]*$/.test(target.effort)
    || typeof target.block !== "string" || !/^block:[\w-]{1,64}$/.test(target.block)) {
    throw Error("Invalid worker identity.");
  }
  const { effort, block } = target;
  const board = await readBoard(effort);
  if (board.host !== "local" || board.name !== effort
    || board.blocks.filter(row => row.id === block).length !== 1) {
    throw Error("This Rex block is no longer on the selected local Board. Refresh and try again.");
  }
  await openInRex(block, run);
}
