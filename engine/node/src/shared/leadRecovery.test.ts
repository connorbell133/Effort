import assert from "node:assert/strict";
import { test } from "node:test";
import { leadFailureMessage, readLeadFailure } from "./leadRecovery.ts";

test("project lead failures survive Electron and HTTP without exposing CLI or IPC details", () => {
  const failure = { code: "harness_exited", message: "Codex exited. Open its Rex session.", session: "Project lead", agent: "codex" };
  const wire = leadFailureMessage("engine warning\n" + JSON.stringify(failure) + "\n");
  for (const error of [Error(wire), Error("Error invoking remote method 'desktop:addProject': Error: " + wire)])
    assert.deepEqual(readLeadFailure(error), failure);
  for (const input of ["spawnSync rex ENOENT\n    at main (/private/a.ts)", '{"code":"new_code","message":"raw stack"}']) {
    const parsed = readLeadFailure(Error(leadFailureMessage(input)));
    assert.equal(parsed.code, "unknown");
    assert.doesNotMatch(parsed.message, /spawnSync|private|raw stack|remote method/);
  }
});
