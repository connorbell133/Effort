import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineError, type Client } from "@effort/client-ts";
import { runDelivery } from "./delivery.ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

const caller = { effort: "Fixture", block: "block:caller" };
const finishText = {
  checks_waiting: "waiting for PR #{n}: {ci}",
  left_summary: "left: {left}", nothing_left: "nothing left",
  pr_opened: "opened {branch} #{n}", pr_updated: "updated {branch} #{n}", pr_uncommitted: "{n} not committed",
  no_remote: "no remote in {dir}", no_pr: "no PR", no_branch: "no branch for {name}",
  proof_posted: "proof for #{n} {head}",
};
const settings = Object.entries(finishText).map(([key, value]) => ({ key: "burst.texts.finish_commands." + key, value }));

function adapter(command: string, respond: (op: string, params: unknown) => unknown) {
  const calls: { op: string; params: unknown }[] = [];
  const output: Output[] = [];
  const shell: ShellInvocation = {
    command, effort: "Fixture", raw: [], options: () => ({}), stdin: () => "",
    write: value => output.push(value), withInterruption: run => run(new AbortController().signal),
  };
  const client: Pick<Client, "requestEngine"> = {
    requestEngine: (async (op: string, params: unknown) => {
      calls.push({ op, params });
      return op === "settings" ? settings : respond(op, params);
    }) as Client["requestEngine"],
  };
  let local = 0;
  return {
    calls, output, local: () => local,
    run: (options: Record<string, unknown> = {}) => runDelivery(shell, options, client, caller, "/tmp/checkout", async () => { local++; }, async () => {}),
  };
}

test("checks wait polls PR status without rerunning merge commands and preserves progress and exit status", async () => {
  let count = 0;
  const checks = adapter("checks", op => op === "pr.status"
    ? { status: "observed", pr: { n: 3, state: "OPEN", ci: count++ === 0 ? "PENDING" : "SUCCESS" } }
    : { status: "checked", availability: "pr", name: "Worker", dir: "/tmp/checkout",
      pr: { n: 3, url: "https://example.invalid/3", state: "OPEN", ci: "SUCCESS", head: "12345678", proof: null, proof_ok: false },
      checks: [], finish: [], merge_gates: [], left: ["proof"] });
  assert.equal(await checks.run({ wait: true, json: true }), 1);
  assert.deepEqual(checks.calls.map(({ op }) => op), ["settings", "pr.status", "pr.status", "pr.checks"]);
  assert.deepEqual(checks.output[0], { kind: "progress", text: "waiting for PR #3: pending" });
  assert.equal(checks.output[1]?.kind, "text");
});

test("a URL proof outside the caller's checkout uses explicitly scoped local administration before any write", async () => {
  const proof = adapter("proof", () => ({ mode: "caller" }));
  await proof.run({ target: "https://example.invalid/proof" });
  assert.deepEqual(proof.calls.map(({ op }) => op), ["proof.scope"]);
  assert.equal(proof.local(), 1);
});

test("a lost PR operation is reported without repeating the push through the standalone path", async () => {
  const pr = adapter("pr", () => { throw new EngineError("disconnected_after_dispatch", "reply lost"); });
  await assert.rejects(pr.run(), /Inspect the original branch/);
  assert.deepEqual(pr.calls.map(({ op }) => op), ["settings", "pr.open"]);
  assert.equal(pr.local(), 0);
});
