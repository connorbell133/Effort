import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// The engine normalises and refuses Project setup saves with its copy of these rules; the form shows the renderer's
// copy beside each field (EFT-296). They must be the same code, or the form offers a save the engine refuses.
test("the renderer's Project setup rules are the engine's", async () => {
  const body = async (path: string) => (await readFile(new URL(path, import.meta.url), "utf8")).replace(/^(\/\/.*\n|\n)*/, "");
  assert.equal(await body("../../../../packages/ui/src/shared/projectSetupRules.ts"),
    await body("../../../../engine/node/src/shared/projectSetupRules.ts"));
});
