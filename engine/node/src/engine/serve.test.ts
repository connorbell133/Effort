import assert from "node:assert/strict";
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

test("archive inventory distinguishes an observed empty session from a failed Rex inventory", async () => {
  const { ServiceModel } = await import("./serve.ts");
  const requests: string[] = [];
  let unavailable = false;
  const link = {
    up: true,
    async request(_op: string, { method }: { method: string }) {
      requests.push(method);
      if (method === "session.list") return { sessions: [{ session_id: "session:example", label: "EFT-193-Fixture" }] };
      if (unavailable) throw Error("Rex link down");
      return { blocks: {} }; // Rex can serialize an empty Lua list as an object.
    },
  } as ConstructorParameters<typeof ServiceModel>[0];
  const service = new ServiceModel(link, () => {});
  const query = { op: "archived.inventory", effort: "EFT-193-Fixture" };
  assert.equal((await service.query(query) as { session: string }).session, "session:example");
  unavailable = true;
  await assert.rejects(service.query(query), /Rex link down/);
  assert.deepEqual(requests, ["session.list", "session.list_blocks", "session.list", "session.list_blocks"]);
  await service.close();
});
