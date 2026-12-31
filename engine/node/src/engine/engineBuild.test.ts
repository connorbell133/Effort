import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readEngineBuild } from "./engineBuild.ts";

test("a packaged engine reports its release and commit, and nothing it cannot vouch for", t => {
  const dir = mkdtempSync(join(tmpdir(), "effort-engine-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = (manifest: unknown) => {
    writeFileSync(join(dir, "engine-artifact.json"), JSON.stringify(manifest));
    return readEngineBuild(dir);
  };
  assert.deepEqual(readEngineBuild(dir), {}, "a source checkout has no manifest");
  const revision = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(read({ desktopRelease: "0.1.3", sourceRevision: revision }), { release: "0.1.3", revision });
  assert.deepEqual(read({ sourceRevision: revision + "-dirty" }), { revision: revision + "-dirty" });
  // 0.1.4-rc.3 and earlier record no commit.
  assert.deepEqual(read({ desktopRelease: "0.1.4-rc.3" }), { release: "0.1.4-rc.3" });
  assert.deepEqual(read({ desktopRelease: "../x", sourceRevision: "main" }), {});
});
