import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("one portfolio request resolves shared project config once and the next sees edits", (t) => {
  const root = mkdtempSync(join(tmpdir(), "effort-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "efforts");
  mkdirSync(config);
  const project = { host: "local", root };
  for (const name of ["first", "second", "third"]) {
    writeFileSync(join(config, name + ".json"), JSON.stringify({ session: name, project }));
  }
  const program = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { ServiceModel } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { loadConfig } from ${JSON.stringify(new URL("./core.ts", import.meta.url).href)};
    import { projectConfigUpdate } from ${JSON.stringify(new URL("./projectConfig.ts", import.meta.url).href)};
    const model = new ServiceModel({ up: true, request: async () => ({ sessions: [] }) }, () => {});
    await model.tick();
    const cfg = loadConfig("first");
    projectConfigUpdate(cfg, { name: "Initial" });
    const read = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = function(path, ...args) {
      if (typeof path === "string" && path.includes("/projects/")) reads++;
      return read.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    const first = await model.query({ op: "portfolio" });
    assert.deepEqual(first.map(e => e.projectName), ["Initial", "Initial", "Initial"]);
    assert.equal(reads, 2, "one read to resolve project ownership and one to load settings");
    projectConfigUpdate(cfg, { name: "Updated" });
    const second = await model.query({ op: "portfolio" });
    assert.deepEqual(second.map(e => e.projectName), ["Updated", "Updated", "Updated"]);
    await model.close();
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: join(root, "state") },
    stdio: "pipe",
  });
});
