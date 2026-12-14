import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));

test("the installed desktop workflow accepts a scoped operation through the private engine", t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "effort-desktop-workflow-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = (op: string, params: object) => execFileSync(process.execPath, [entry, "desktop-workflow", op, JSON.stringify(params)], {
    cwd: directory,
    env: { ...process.env, HOME: directory, REX_EFFORT_HOME: join(directory, "config"), REX_EFFORT_STATE: join(directory, "state") },
    encoding: "utf8", stdio: "pipe",
  });
  const inspected = JSON.parse(run("project.inspect", { host: "local", checkout: directory }));
  assert.equal(inspected.root, directory);
  assert.throws(() => run("checkout.action", { effort: "Fixture", action: "unknown", path: directory }), /Invalid engine operation parameters/);
  assert.throws(() => run("settings.unset", { scope: { kind: "global" }, key: "burst.hosts" }), /Unsupported desktop workflow/);
});
