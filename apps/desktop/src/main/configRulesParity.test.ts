import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import * as engine from "../../../../engine/node/src/shared/configRules.ts";
import * as shared from "../../../../packages/ui/src/shared/configRules.ts";
import { defaults } from "../../../../engine/node/src/engine/core.ts";
import { effortSetting } from "../../../../packages/ui/src/components/dashboard/projectDashboard.logic.ts";
import { effortSettingCopy } from "../../../../packages/ui/src/components/settings/effortSettings.logic.ts";

// The engine refuses a profile name or field value by configRules.ts; the renderer reads its own copy to say why at the
// field before asking (EFT-291, EFT-308). They must be the same code, or a field offers what the engine refuses.
test("the renderer's config rules are the engine's, line for line", async () => {
  const body = async (path: string) =>
    (await readFile(new URL(path, import.meta.url), "utf8")).replace(/^(\/\/.*\n|\n)*/, "");
  assert.equal(await body("../../../../packages/ui/src/shared/configRules.ts"), await body("../../../../engine/node/src/shared/configRules.ts"));
  for (const name of ["ui", "a/b", "__proto__", "orchestrator", "x".repeat(65)])
    assert.equal(shared.configNameProblem(name, { project: true }), engine.configNameProblem(name, { project: true }), name);
});

// Settings → Effort lists every key of the engine's effort `defaults` the project dashboard does not own. A key added
// there without copy showed as its raw name (screen_chrome, EFT-297); this reads the engine's own list, not a copy of it.
test("every effort setting the engine has carries a label and a description", () => {
  const shown = Object.keys(defaults).filter((key) => key !== "burst" && effortSetting(key));
  const missing = shown.filter((key) => !effortSettingCopy[key]?.label || !effortSettingCopy[key]?.description);
  assert.deepEqual(missing, [], "add each to effortSettingCopy in packages/ui/src/components/settings/effortSettings.logic.ts");
  assert.deepEqual(Object.keys(effortSettingCopy).filter((key) => !shown.includes(key)), [], "copy for a key the page never shows");
});
