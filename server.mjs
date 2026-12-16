// node server.mjs TREE PORT
const [tree, port] = process.argv.slice(2);
const { serveBridge } = await import(tree + "/packages/gateway/node.ts");
const { isBrowserMethod } = await import(tree + "/packages/gateway/src/browserRoutes.ts");
const { browserSdkHandlers } = await import(tree + "/packages/gateway/src/browserOperations.ts");
const { EngineError } = await import(tree + "/packages/gateway/node_modules/@effort/client-ts/dist/index.js");
const { fixtureBridge } = await import(tree + "/packages/ui/src/shared/fixtureBridge.ts");
const raw = "Unterminated string in JSON at position 32 (line 1 column 33)";
const client = {
  ready: () => true,
  requestEngine: async (op, p) => {
    if (op === "caller.resolve") return null;
    if (op === "portfolio") return [{ name: "qa-opus-c", effort: true, live: true }, { name: "Burst", effort: true, live: true }];
    if (op === "archived" || op === "board") {
      if (p.effort === "qa-opus-c") throw new EngineError("operation_failed", raw);
      return op === "board" ? { blocks: [] } : [];
    }
    if (op === "transcript.resolve") return null;
    if (op === "screen") return "connor@studio ~/Effort % rex-effort board\nBurst: 2 working, 1 done\n\nThis is the plain session's live screen.";
    throw new EngineError("operation_failed", "unexpected " + op);
  },
};
const real = browserSdkHandlers(client, () => {}).handlers;
const handlers = {};
for (const [k, v] of Object.entries(fixtureBridge)) if (typeof v === "function" && isBrowserMethod(k)) handlers[k] = v.bind(fixtureBridge);
for (const k of ["capture", "transcriptSlice"]) handlers[k] = real[k];
serveBridge(handlers, cb => fixtureBridge.onChange(cb), undefined, tree + "/apps/web/dist").listen(Number(port), "127.0.0.1", () => console.log("up " + port));
