import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { Client } from "@effort/client-ts";
import { runCheckout } from "./checkout.ts";
import { assertServiceThroughOwner } from "./fixtures/connectedOwner.ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

test("service start keeps CLI JSON and routes it to the engine with the caller's directory", async () => {
  const output: Output[] = [];
  const requested: Array<{ op: string; params: Record<string, unknown> }> = [];
  const client = {
    async requestEngine(op: string, params: Record<string, unknown>) {
      requested.push({ op, params });
      return { status: "done", value: { block: "block:service", name: "fixture", cwd: "/repo/tmp", port: 32001, label: "services/fixture" } };
    },
  } as unknown as Client;
  const shell: ShellInvocation = {
    command: "service", effort: "Fixture", raw: [],
    options: () => undefined,
    stdin: () => "",
    write: value => output.push(value),
    withInterruption: work => work(new AbortController().signal),
  };
  await runCheckout(shell, { name: "fixture", dir: "tmp", command: ["printf", "hello"], json: true }, client, "Fixture", {
    cwd: "/repo", block: "block:caller",
  });
  assert.equal(requested.length, 1);
  const { op, params } = requested[0]!;
  assert.equal(op, "service.start");
  assert.match(String(params.requestId), /^[a-f0-9-]{36}$/);
  const { requestId, ...withoutId } = params;
  assert.deepEqual(withoutId, { effort: "Fixture", name: "fixture", cwd: "/repo/tmp", words: ["printf", "hello"], callerBlock: "block:caller" });
  assert.deepEqual(output, [{ kind: "json", value: {
    block: "block:service", name: "fixture", cwd: "/repo/tmp", port: 32001, label: "services/fixture", cmd: "printf hello",
  } }]);
});

test("a waiting hold does not retry a request whose reply was lost", async () => {
  const lost = Object.assign(Error("confirmation was lost"), { code: "disconnected_after_dispatch" });
  const ops: string[] = [];
  const client = {
    async requestEngine(op: string) { ops.push(op); throw lost; },
  } as unknown as Client;
  const shell: ShellInvocation = {
    command: "hold", effort: "Fixture", raw: [],
    options: () => undefined,
    stdin: () => "",
    write: () => assert.fail("A lost reply must not produce success"),
    withInterruption: work => work(new AbortController().signal),
  };
  await assert.rejects(runCheckout(shell, { items: ["port:3000"], wait: true }, client, "Fixture", { cwd: "/repo", block: "block:caller" }),
    { code: "disconnected_after_dispatch" });
  assert.deepEqual(ops, ["checkout.tryHold"]);
});

test("a waiting hold interrupted during a claim accepts a settled success but never polls again", async () => {
  for (const status of ["held", "busy"] as const) {
    const controller = new AbortController();
    const output: Output[] = [];
    const ops: string[] = [];
    const client = {
      async requestEngine(op: string) {
        ops.push(op);
        assert.equal(ops.length, 1);
        controller.abort(Error("interrupted"));
        return status === "held" ? { status, hold: { block: "Worker", items: ["db:fixture"] } }
          : { status, taken: ["db:fixture (held by Holder)"] };
      },
    } as unknown as Client;
    const result = runCheckout({
      command: "hold", effort: "Fixture", raw: [],
      options: () => undefined, stdin: () => "", write: item => output.push(item),
      withInterruption: work => work(controller.signal),
    }, { items: ["db:fixture"], wait: true }, client, "Fixture", { cwd: "/repo", block: "block:worker" });
    if (status === "held") await result;
    else await assert.rejects(result, /interrupted/);
    assert.deepEqual(ops, ["checkout.tryHold"]);
    assert.deepEqual(output, status === "held" ? [{ kind: "text", text: "Worker holds db:fixture" }] : []);
  }
});

test("the public CLI waits for Rex before resolving a caller and before starting a service", async t => {
  const entry = fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url));
  await assertServiceThroughOwner(t, entry);
});
