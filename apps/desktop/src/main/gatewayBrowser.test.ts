import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@effort/client-ts";

type Handlers = Record<string, (...args: unknown[]) => Promise<unknown>>;
const gatewayModule = new URL("browserOperations.js", import.meta.resolve("@effort/gateway"));

test("the gateway serves the Team Lead and setup reads from the local engine", async () => {
  const { browserSdkHandlers } = await import(gatewayModule.href) as {
    browserSdkHandlers(client: Client, changed: () => void, journal: undefined, probe: unknown): { handlers: Handlers };
  };
  const requests: [string, unknown][] = [];
  const answers: Record<string, unknown> = {
    "project.provider": { agent: "claude", existing: true },
    "project.lead.binding": { effort: "Board", block: "block:lead", project: '["local","/work"]', kind: "claude", session: "s1" },
    "settings.global": [{ key: "burst.default", value: "main" }],
    "setup.skills": true,
  };
  const client = {
    up: () => true,
    ready: () => true,
    requestEngine: async (op: string, params: unknown) => { requests.push([op, params]); return answers[op]; },
  } as unknown as Client;
  const probes: string[] = [];
  const probe = async (cmd: string) => { probes.push(cmd); return { code: null, out: "", missing: true }; };
  const { handlers } = browserSdkHandlers(client, () => {}, undefined, probe);

  assert.deepEqual(await handlers.projectProvider("Board"), answers["project.provider"]);
  assert.deepEqual(await handlers.leadBinding("Board", "block:lead", '["local","/work"]'), answers["project.lead.binding"]);
  assert.deepEqual(requests.slice(0, 2), [
    ["project.provider", { host: "local", effort: "Board" }],
    ["project.lead.binding", { host: "local", effort: "Board", block: "block:lead", project: '["local","/work"]' }],
  ]);
  await assert.rejects(handlers.leadBinding("Board", "/tmp/file", "x"), /Invalid parameters/);

  const first = await handlers.setupStatus() as { items: { id: string; state: string }[]; canManageLinearKey: boolean };
  assert.equal(first.canManageLinearKey, false);
  assert.equal(first.items.find(item => item.id === "rex-link")?.state, "ready");
  assert.equal(first.items.find(item => item.id === "rex")?.state, "missing");
  const checks = probes.length;
  assert.equal(await handlers.setupStatus(), first, "a second read within two seconds reuses the check");
  assert.equal(probes.length, checks);
  assert.notEqual(await handlers.setupStatus(true), first, "Check again runs a new check");
  assert.ok(probes.length > checks);
});
