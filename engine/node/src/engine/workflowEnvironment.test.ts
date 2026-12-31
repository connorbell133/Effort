import assert from "node:assert/strict";
import { test } from "node:test";
import { finishWorkerEnvironment, workflowEnvironment } from "./workflowEnvironment.ts";

test("workers ask the daemon's own Rex server and never get its credentials", t => {
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  process.env.REX_SERVER = "unix:///fixture/rex.sock";
  process.env.GH_TOKEN = "fixture-token";
  for (const environment of [finishWorkerEnvironment(), workflowEnvironment()]) {
    assert.equal(environment.REX_SERVER, "unix:///fixture/rex.sock");
    assert.equal(environment.GH_TOKEN, undefined);
  }
});
