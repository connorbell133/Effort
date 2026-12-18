import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setupAction, setupTerminalScript } from "../../apps/desktop/src/main/setupTerminal.ts";

const fixture = JSON.parse(readFileSync(new URL("../../tests/fixtures/rune/settings/setup-actions.json", import.meta.url)));
const preview = (id, harness) => setupAction(id, harness, "/fixture/repo", "/fixture/effort", "github.example");
const enterGate = 'IFS= read -r reply || exit\n[ -z "$reply" ] || exit';

test("the native intent fixture matches Electron's fixed local preview rules", () => {
  for (const harness of ["codex", "claude", "custom"]) {
    for (const id of fixture.fixed) {
      const action = preview(id, harness);
      assert.ok(action.label && action.command);
      const script = setupTerminalScript(action);
      assert.ok(script.includes("Press Enter to run these commands, or Ctrl-C to cancel."));
      assert.ok(script.includes(`${enterGate}\n(\nset -e\n${action.command}\n)`));
    }
    for (const id of fixture.invalid) assert.throws(() => preview(id, harness), /Unknown setup action/);
    for (const id of fixture.knownHarnessOnly) {
      if (harness === "custom") assert.throws(() => preview(id, harness), /Unknown setup action/);
      else assert.ok(preview(id, harness).command);
    }
  }
});
