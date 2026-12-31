import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineError, type Client } from "@effort/client-ts";
import type { Handlers } from "./http.ts";

type Calls = { operation: string; params: any }[];

/** The gateway's browser handlers over a fake engine (each answer keyed by operation). */
async function gateway(answers: Record<string, (params: any) => unknown>, ready = (_op: string) => true) {
  const gatewayModule = new URL("browserOperations.js", import.meta.resolve("@effort/gateway"));
  const { browserSdkHandlers } = await import(gatewayModule.href) as {
    browserSdkHandlers(client: Client, changed: () => void): { handlers: Handlers };
  };
  const calls: Calls = [];
  const client = {
    ready,
    // An engine from before `transcript.slice`: gatewayWatch.test.ts covers one that offers it.
    ownerLink: async () => ({ operations: ["terminal.history"] }),
    requestEngine: async (operation: string, params: any) => {
      calls.push({ operation, params });
      const answer = answers[operation];
      if (!answer) throw Error("unexpected " + operation);
      return answer(params);
    },
  } as unknown as Client;
  return { handlers: browserSdkHandlers(client, () => {}).handlers, calls };
}

const plainBlock = "block:plain";
const history = { log: "x", rev: 1, total: 1, start: 0, messages: [{ text: "recorded by Burst" }], changed: [] };

test("a block in no effort now reads the transcript the effort recorded, as the desktop app does (EFT-286)", async () => {
  const { handlers, calls } = await gateway({
    // A live block in a plain Rex session: no configured effort holds it.
    "caller.resolve": () => null,
    portfolio: () => [{ name: "Burst", effort: true, live: true }],
    archived: () => [],
    board: () => ({ blocks: [] }),
    "transcript.resolve": () => ({ effort: "Burst" }),
    "terminal.history": () => history,
  });
  assert.deepEqual(await handlers.transcriptSlice(plainBlock, { limit: 20 }), history);
  assert.deepEqual(calls.at(-1), { operation: "terminal.history", params: { effort: "Burst", block: plainBlock, query: { limit: 20 } } });
});

test("a block in no effort with no recorded transcript is an empty chat, not a failure (EFT-286)", async () => {
  const { handlers } = await gateway({
    "caller.resolve": () => null,
    portfolio: () => [],
    "transcript.resolve": () => null,
  });
  assert.deepEqual(await handlers.transcriptSlice(plainBlock), { log: "", rev: 0, total: 0, start: 0, messages: [], changed: [] });
});

test("a closed block that left its effort's records still finds the effort that recorded it (EFT-286)", async () => {
  const { handlers } = await gateway({
    "caller.resolve": (p) => { throw new EngineError("operation_failed", "no Rex session named " + p.block); },
    portfolio: () => [],
    "transcript.resolve": () => ({ effort: "Burst" }),
    "terminal.history": () => history,
  });
  assert.deepEqual(((await handlers.transcriptSlice(plainBlock)) as typeof history).messages, history.messages);
});

test("a block the host does not have, and that no effort recorded, stays not found (EFT-263)", async () => {
  const { handlers } = await gateway({
    "caller.resolve": (p) => { throw new EngineError("operation_failed", "no Rex session named " + p.block); },
    portfolio: () => [],
    "transcript.resolve": () => null,
  });
  await assert.rejects(handlers.transcriptSlice("block:xyz"), /no Rex session named block:xyz/);
});

test("the effort that holds a block now wins over the records, and real failures are not hidden", async () => {
  const { handlers, calls } = await gateway({
    "caller.resolve": () => ({ effort: "Current", block: plainBlock }),
    "terminal.history": () => history,
  });
  await handlers.transcriptSlice(plainBlock);
  assert.deepEqual(calls.map(c => c.operation), ["caller.resolve", "terminal.history"]);

  const failing = await gateway({ "caller.resolve": () => { throw new EngineError("operation_failed", "Permission denied"); }, portfolio: () => [] });
  await assert.rejects(failing.handlers.transcriptSlice(plainBlock), /Permission denied/);
});

test("an engine without transcript.resolve keeps the earlier not-found answer", async () => {
  const { handlers } = await gateway({ "caller.resolve": () => null, portfolio: () => [] }, op => op !== "transcript.resolve");
  await assert.rejects(handlers.transcriptSlice(plainBlock), (error: Error) => error.name === "NotFoundError");
});

test("one effort the engine cannot read does not stop a plain session's block from resolving (EFT-314)", async () => {
  const damaged = "effort Broken: its state file /s/Broken/state.json is damaged (Unterminated string in JSON at position 32)";
  const { handlers, calls } = await gateway({
    "caller.resolve": () => null,
    portfolio: () => [{ name: "Broken", effort: true, live: true }, { name: "Burst", effort: true, live: true }],
    archived: (p) => { if (p.effort === "Broken") throw new EngineError("operation_failed", damaged); return []; },
    board: (p) => { if (p.effort === "Broken") throw new EngineError("operation_failed", damaged); return { blocks: [] }; },
    "transcript.resolve": () => ({ effort: "Burst" }),
    "terminal.history": () => history,
  });
  assert.deepEqual(await handlers.transcriptSlice(plainBlock, { limit: 20 }), history);
  assert.deepEqual(calls.at(-1), { operation: "terminal.history", params: { effort: "Burst", block: plainBlock, query: { limit: 20 } } });

  // The engine going away is not one effort's failure: the lookup still says so.
  const down = await gateway({
    "caller.resolve": () => null,
    portfolio: () => [{ name: "Burst", effort: true, live: true }],
    archived: () => { throw new EngineError("unavailable_before_dispatch", "The engine stopped."); },
  });
  await assert.rejects(down.handlers.transcriptSlice(plainBlock), /The engine stopped/);
});
