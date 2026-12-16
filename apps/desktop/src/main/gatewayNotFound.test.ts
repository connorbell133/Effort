import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { EngineError, type Client } from "@effort/client-ts";
import { serveBridge, type Handlers } from "./http.ts";

/** One JSON POST to the bridge. */
function post(port: number, name: string, args: unknown[]) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request({ port, method: "POST", path: "/bridge/" + name, headers: { host: "localhost", "content-type": "application/json" } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(args));
  });
}

test("the gateway answers a missing session 404 on board, inspectProject and transcriptSlice (EFT-263)", async (t) => {
  const gatewayModule = new URL("browserOperations.js", import.meta.resolve("@effort/gateway"));
  const { browserSdkHandlers } = await import(gatewayModule.href) as {
    browserSdkHandlers(client: Client, changed: () => void): { handlers: Handlers };
  };
  // What the engine answers today for an effort or block this host does not have (seen on a live gateway).
  const known = "Known";
  const client = {
    ready: () => true,
    requestEngine: async (operation: string, params: any) => {
      if (operation === "portfolio") return [{ name: known, session: "Known session", effort: true, live: true },
        { name: "Effort App", session: "Effort App", effort: false, live: true }];
      if (operation === "board") throw new EngineError("operation_failed", "no Rex session named " + params.effort);
      if (operation === "project.inspect") {
        // A plain Rex session has no effort config: the engine says so as "not found" (EFT-276).
        if (params.effort === "Effort App") throw new EngineError("operation_failed", "no configured effort named Effort App");
        throw new EngineError("operation_failed", "Project leads require a configured effort");
      }
      if (operation === "terminal.history") throw new EngineError("operation_failed", "Could not read this effort's terminal history.");
      // core.ts sessionId names a missing block as a block (EFT-322), not "no Rex session named block:…".
      if (operation === "caller.resolve") throw new EngineError("operation_failed", "no Rex session has block " + params.block);
      if (operation === "archived") return [];
      if (operation === "transcript.resolve") return null; // no effort recorded a transcript for it (EFT-286)
      throw Error("unexpected " + operation);
    },
  } as unknown as Client;
  const { handlers } = browserSdkHandlers(client, () => {});
  const server = serveBridge(handlers, () => () => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  for (const [name, args] of [
    ["board", ["NoSuchEffort"]],
    ["inspectProject", ["NoSuchEffort"]],
    ["transcriptSlice", [{ effort: "NoSuchEffort", block: "block:xyz" }]],
    ["transcriptSlice", ["block:xyz"]],
  ] as const) {
    const answer = await post(port, name, [...args]);
    assert.equal(answer.status, 404, `${name} ${JSON.stringify(args)}: ${answer.body.error}`);
    assert.equal(answer.body.code, "not_found", name);
  }
  assert.match((await post(port, "inspectProject", ["NoSuchEffort"])).body.error, /No effort or Rex session named NoSuchEffort/);
  const block = (await post(port, "transcriptSlice", ["block:xyz"])).body.error;
  assert.match(block, /no Rex session has block block:xyz/);
  assert.doesNotMatch(block, /session named block:/, "a block id is not a session name (EFT-322)");

  // A plain Rex session is on this host, but owns no project: an expected answer, not a server fault (EFT-276).
  const plain = await post(port, "inspectProject", ["Effort App"]);
  assert.equal(plain.status, 404, plain.body.error);
  assert.equal(plain.body.code, "not_found");
  assert.match(plain.body.error, /no configured effort named Effort App/);

  // An effort the host has keeps its real failure: a broken read is still a 500, never hidden as "not found".
  for (const [name, args] of [["inspectProject", [known]], ["transcriptSlice", [{ effort: known, block: "block:a" }]]] as const) {
    const answer = await post(port, name, [...args]);
    assert.equal(answer.status, 500, name);
    assert.equal(answer.body.code, undefined, name);
  }
});
