import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("project activity works for an offline member and distinguishes unmapped services", t => {
  const root = mkdtempSync(join(tmpdir(), "project-activity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "efforts"));
  writeFileSync(join(root, "efforts", "member.json"), JSON.stringify({
    session: "member", project: { host: "local", root },
  }));
  const program = `
    import assert from "node:assert/strict";
    import { ServiceModel } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    const service = new ServiceModel({ up: false }, () => {});
    const history = await service.query({ op: "project-activity", effort: "member" });
    assert.equal(history.project_key, JSON.stringify(["local", ${JSON.stringify(realpathSync(root))}]));
    assert.deepEqual([history.github, history.linear, history.prs, history.issues], [[], [], [], []]);
    await assert.rejects(service.query({ op: "project-activity", effort: "../member" }), /effort/i);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: join(root, "state") },
  });
});

test("the project activity service attributes exact retained evidence only to members of this project", t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "activity-attribution-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "efforts"));
  const paths = [root, join(root, "other")];
  mkdirSync(paths[1]);
  const url = "https://github.com/org/repo/pull/1";
  for (const [name, checkout, tickets] of [
    ["owner", paths[0], ["ONE-1"]], ["observer", paths[0], []], ["elsewhere", paths[1], ["ONE-1"]],
  ] as const) {
    const state = join(root, name + ".state");
    writeFileSync(join(root, "efforts", name + ".json"), JSON.stringify({ session: name, project: { host:"local", root:checkout }, tickets, state }));
    writeFileSync(state, JSON.stringify({ archived: name === "observer" ? {} : { first:{name:"burst",prs:[{url}]} } }));
  }
  const module = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const program = `
    import assert from "node:assert/strict";
    import { loadConfig } from ${module("./core.ts")};
    import { projectConfigUpdate } from ${module("./projectConfig.ts")};
    import { activitySnapshot } from ${module("./projectActivity.ts")};
    import { linearCredential } from ${module("../node/linearCredential.ts")};
    import { ServiceModel } from ${module("./serve.ts")};
    const folder = { path: ${JSON.stringify(root)}, repo: "org/repo", prefixes:["ONE"] };
    const config = projectConfigUpdate(loadConfig("owner"), { folders:JSON.stringify([folder]), linear_projects:'[{"id":"linear"}]' });
    linearCredential.read = async () => "fixture";
    const source = { status:"ok", checked_at:new Date().toISOString() };
    await activitySnapshot(config, Date.now(),
      async () => ({ source, rows:[{url:${JSON.stringify(url)}, merged_at:source.checked_at}, {url:"https://github.com/org/repo/pull/2", merged_at:source.checked_at}] }),
      async () => ({ source, rows:["1","2"].map(id => ({id, identifier:"ONE-" + id, completed_at:source.checked_at})) }));
    const service = new ServiceModel({up:false}, () => {});
    const data = await service.query({op:"project-activity", effort:"observer"});
    assert.deepEqual(data.prs.map(p => p.efforts), [["owner"], []]);
    assert.deepEqual(data.issues.map(i => i.efforts), [["owner"], []]);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, REX_EFFORT_HOME: root, REX_EFFORT_STATE: join(root, "state") },
  });
});
