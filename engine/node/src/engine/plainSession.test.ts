// A plain Rex session (no effort config) is not an effort: one engine answer, reported on its portfolio row, and every
// effort-only operation refuses it (EFT-318).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "effort-plain-"));
process.env.REX_EFFORT_HOME = home;
process.env.REX_EFFORT_STATE = join(home, "state");
const { initConfig, isEffort, loadConfig } = await import("./core.ts");
const { summary } = await import("./model.ts");
const { applyUpkeep, previewUpkeep } = await import("./upkeepOperation.ts");
after(() => rmSync(home, { recursive: true, force: true }));

test("a session with no effort config is not an effort until init makes it one", () => {
  const plain = loadConfig("Effort App", { allowPath: false });
  assert.equal(isEffort(plain), false);
  assert.equal(summary(plain, true).effort, false);
  initConfig("Made Effort");
  const made = loadConfig("Made Effort", { allowPath: false });
  assert.equal(isEffort(made), true);
  assert.equal(summary(made, true).effort, true);
});

for (const action of ["sweep", "retire", "close"] as const) {
  test(`${action} refuses a plain session before it reads Rex or writes state`, async () => {
    const plain = loadConfig("Plain Session", { allowPath: false });
    const request = { effort: plain.name, action };
    await assert.rejects(previewUpkeep(plain, request), /Plain Session is not a configured effort/);
    await assert.rejects(applyUpkeep(plain, request), /Plain Session is not a configured effort/);
    assert.equal(existsSync(join(home, "state", "Plain Session")), false, "no state directory for a plain session");
  });
}

test("closing one named block still works in a plain session: only effort-wide upkeep is refused", async () => {
  const plain = loadConfig("Plain Session", { allowPath: false });
  const request = { effort: plain.name, action: "retire" as const, block: "block:00000000-0000-4000-8000-000000000001", exactBlock: true };
  // Past the effort gate it goes on to ask Rex, which this test has none of.
  await assert.rejects(previewUpkeep(plain, request), (e: Error) => !/not a configured effort/.test(e.message));
});
