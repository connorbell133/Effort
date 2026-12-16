import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("project settings share legacy profiles across efforts, preserve data and resolve conflicts explicitly", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-project-config-"));
  try {
    mkdirSync(join(home, "efforts"));
    const folder = join(home, "repo");
    mkdirSync(folder);
    mkdirSync(join(home, "other")); // a new context folder must exist on the host (EFT-296)
    for (const name of ["one", "two"]) {
      writeFileSync(join(home, "efforts", name + ".json"), JSON.stringify({
        session: name,
        project: { host: "local", root: folder },
        tickets: [name],
        agent_cmd: name === "one" ? "codex" : "opencode",
        burst: { profiles: { backend: { model: name }, custom: { model: "shared-custom" } }, texts: { read: name } },
      }));
    }
    const module = new URL("./projectConfig.ts", import.meta.url).href;
    const burst = new URL("./burst.ts", import.meta.url).href;
    const core = new URL("./core.ts", import.meta.url).href;
    const program = `import assert from 'node:assert/strict';
      import {projectConfig,projectConfigUpdate,jjDiffProject,withProjectResolution} from ${JSON.stringify(module)};
      import {loadBurst,profiles,settings} from ${JSON.stringify(burst)};
      import {loadConfig} from ${JSON.stringify(core)};
      const a = loadConfig("one"), b = loadConfig("two");
      assert.deepEqual(projectConfig(a).conflicts,[{key:'burst.profiles.backend.model',efforts:['one','two']}]);
      assert.throws(()=>loadBurst(a),/conflict/i);
      const before=projectConfig(a);
      assert.equal(jjDiffProject(a,[],a.project.root).enabled,false);
      assert.throws(()=>projectConfigUpdate(a,{jj_enabled:'"yes"'}),/expected boolean/);
      const after = projectConfigUpdate(a, {
        jj_enabled: "true",
        name: "Shared",
        "burst.profiles.backend.model": "shared",
        folders: JSON.stringify([
          { path: ${JSON.stringify(folder)} },
          { path: ${JSON.stringify(join(home, "other"))}, prefixes: ["ABC"] },
        ]),
        linear_projects: '[{"id":"linear-id","name":"Work"}]',
      });
      assert.equal(jjDiffProject(b,[],b.project.root).enabled,true);
      assert.equal(jjDiffProject(a,[],${JSON.stringify(join(home,"unrelated"))}),null);
      assert.equal(jjDiffProject({project:{...a.project,host:"remote"}},[],a.project.root),null);
      projectConfigUpdate(a,{jj_enabled:null});
      assert.equal(jjDiffProject(b,[],b.project.root).enabled,false);
      assert.equal(after.key,before.key);
      assert.deepEqual(after.conflicts,[]);
      for (const cfg of [a, b]) {
        assert.equal(loadBurst(cfg).profiles.backend.model,'shared');
        assert.equal(profiles(cfg).find(p=>p.name==='backend').source.model,'project');
        assert.equal(settings(cfg).find(r=>r.key==='burst.profiles.backend.model').source,'project');
        assert.equal(projectConfig(cfg).name,'Shared');
        assert.equal(profiles(cfg).find(p=>p.name==='custom').agent,'claude');
      }
      assert.equal(loadBurst(a).texts.read,'one');
      assert.deepEqual(a.tickets,['one']);
      assert.equal(projectConfig({project:{host:'local',root:${JSON.stringify(join(home,'other'))}}}).key,before.key);
      assert.notEqual(projectConfig({project:{host:'remote',root:${JSON.stringify(folder)}}}).key,before.key);
      assert.throws(()=>projectConfigUpdate(a,{'folders':'[{"path":"relative"}]'}),/full path that starts with/);
      assert.throws(()=>projectConfigUpdate(a,{'burst.profiles.backend.api_key':'secret'}),/profile|unsupported/i);
      // readonly is a profile key a project may set, as shared and proof are.
      projectConfigUpdate(a,{'burst.profiles.backend.readonly':'true'});
      assert.equal(profiles(b).find(p=>p.name==='backend').readonly,true);
      assert.throws(()=>projectConfigUpdate(a,{'burst.profiles.backend.readonly':'"yes"'}),/invalid profile field/);
      projectConfigUpdate(a,{'burst.profiles.backend.readonly':null});
      assert.equal(profiles(b).find(p=>p.name==='backend').readonly,false);
      assert.throws(()=>projectConfigUpdate(a,{'__proto__.bad':'bad'}),/unsupported|invalid/i);
      assert.equal(projectConfig(a).name,'Shared');
      // The Checkout policy is set per project, validated, and an effort's own policy is the more specific one.
      assert.throws(()=>projectConfigUpdate(a,{'burst.checkout_policy.mode':'sometimes'}),/checkout_policy/);
      assert.throws(()=>projectConfigUpdate(a,{'burst.checkout_policy.max_checkouts':'-1'}),/checkout_policy/);
      projectConfigUpdate(a,{'burst.checkout_policy.mode':'manual','burst.checkout_policy.max_checkouts':'3'});
      assert.equal(loadBurst(b).checkout_policy.mode,'manual');
      assert.equal(loadBurst(b).checkout_policy.max_checkouts,3);
      assert.equal(loadBurst({...a,burst:{...a.burst,checkout_policy:{mode:'ask'}}}).checkout_policy.mode,'ask');
      assert.equal(settings(b).find(r=>r.key==='burst.checkout_policy.mode').source,'project');
      projectConfigUpdate(a,{'burst.checkout_policy':null});
      assert.equal(loadBurst(b).checkout_policy.mode,'automatic');
      projectConfigUpdate(a,{'burst.profiles.backend.model':null});
      assert.equal(projectConfig(b).conflicts.length,0);
      assert.notEqual(loadBurst(b).profiles.backend.model,'one');
      assert.notEqual(loadBurst(b).profiles.backend.model,'two');
      withProjectResolution(() => {
        const cached=projectConfig(a);
        assert.equal(cached.name,'Shared');
        const saved=projectConfigUpdate(a,{'name':'Fresh within scope','burst.profiles.backend.model':'fresh-model'});
        assert.equal(saved.name,'Fresh within scope');
        assert.equal(saved.burst.profiles.backend.model,'fresh-model');
        assert.equal(projectConfig(b).name,'Fresh within scope');
        assert.equal(loadBurst(b).profiles.backend.model,'fresh-model');
      });
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
    assert.equal(JSON.parse(readFileSync(join(home,"efforts/one.json"),"utf8")).burst.profiles.backend.model,"one");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("normal CLI resolves legacy live cwd/worktrees and shares edits and resets with a dedicated lead", (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "effort-project-cli-")));
  try {
    const repo = join(home, "repo"), tree = join(home, "tree");
    mkdirSync(repo);
    mkdirSync(join(home, "docs")); // a new context folder must exist on the host (EFT-296)
    mkdirSync(join(home, "efforts"));
    const git = (...args: string[]) => execFileSync("git",["-C",repo,...args],{stdio:"pipe"});
    git("init", "-q");
    git("-c","user.name=Fixture","-c","user.email=fixture@example.com","commit","--allow-empty","-qm","fixture");
    git("worktree","add","-qb","tree",tree);
    writeFileSync(join(home, "efforts/legacy.json"), JSON.stringify({
      session: "Legacy",
      orchestrator: "Orchestrator",
      tickets: ["OUTSIDE-1"],
      burst: { profiles: { backend: { model: "legacy", unfamiliar: { setting: "retained" } } } },
    }));
    writeFileSync(join(home,"efforts/lead.json"),JSON.stringify({session:"Lead",project:{host:"local",root:repo},project_lead:JSON.stringify(["local",repo])}));
    writeFileSync(join(home,"burst.json"),JSON.stringify({profiles:{backend:{model:"global"}}}));
    writeFileSync(join(home,"rex"),`#!${process.execPath}
      const a=process.argv.slice(2);
      require("node:fs").appendFileSync(${JSON.stringify(join(home,"calls"))},JSON.stringify(a)+"\\n");
      console.log(JSON.stringify(a[1]==='-s'?{blocks:[{block:{creator_name:'com.superlogical.terminal',block_id:'block:fixture',label:'Orchestrator'},process:{foreground:{cwd:${JSON.stringify(tree)}}}}],view:{windows:[]}}:{sid:'session:legacy'}));`);
    chmodSync(join(home,"rex"),0o700);
    const cli = fileURLToPath(new URL("../../../../bin/rex-effort",import.meta.url));
    const env = {
      ...process.env,
      PATH: home + ":/usr/bin:/bin",
      REX_EFFORT_HOME: home,
      REX_EFFORT_STATE: join(home, "state"),
      REX_BLOCK: "block:wrong",
      REX_SESSION: "session:wrong",
    };
    const invoke = (effort: string,...args: string[]) => execFileSync(process.execPath,[cli,"-e",effort,...args],{env,encoding:"utf8"});
    const projectModule = new URL("./projectConfig.ts",import.meta.url).href;
    const burstModule = new URL("./burst.ts",import.meta.url).href;
    const coreModule = new URL("./core.ts",import.meta.url).href;
    const measured = execFileSync(process.execPath,["--input-type=module","-e",`
      import assert from 'node:assert/strict';
      import {withProjectResolution,projectConfig,projectIdentity} from ${JSON.stringify(projectModule)};
      import {loadBurst,settings,profiles} from ${JSON.stringify(burstModule)};
      import {loadConfig} from ${JSON.stringify(coreModule)};
      const cfg=loadConfig('legacy');
      const started=performance.now();
      withProjectResolution(() => {
        for (let i = 0; i < 25; i++) {
          assert.equal(loadBurst(cfg).profiles.backend.unfamiliar.setting,'retained');
          assert.ok(settings(cfg).some(r=>r.key==='burst.profiles.backend.unfamiliar.setting'));
          assert.equal(profiles(cfg).find(p=>p.name==='backend').model,'legacy');
          assert.equal(projectConfig(cfg).burst.profiles.backend.unfamiliar,undefined);
        }
      });
      console.log(JSON.stringify({milliseconds:performance.now()-started}));
    `],{env,encoding:"utf8"});
    t.diagnostic(`25 settings + profiles + burst resolutions: ${Math.round(JSON.parse(measured).milliseconds)} ms; one legacy Rex snapshot`);
    const scans = readFileSync(join(home,"calls"),"utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(scans.filter(args => args[0] === 'do' && args[1] === '-s').length,1,
      "25 repeated profile/settings/burst resolutions within a poll share one legacy Rex snapshot");
    const before = JSON.parse(invoke("legacy","project-config","--json"));
    assert.equal(before.root,repo);
    assert.equal(before.key,JSON.parse(invoke("lead","project-config","--json")).key);
    invoke("legacy","config","patch","burst.profiles.backend",'{"agent":"codex","model":"gpt-project"}');
    const read = () => JSON.parse(invoke("lead","profiles","--json")).find((p: {name:string}) => p.name === "backend");
    assert.equal(read().model, "gpt-project");
    assert.equal(read().source.model, "project");
    invoke("lead","config","unset","burst.profiles.backend.model");
    assert.equal(read().model, "global");
    assert.equal(read().source.model, "global");
    invoke("legacy", "project-config", "--update", JSON.stringify({
      folders: JSON.stringify([
        { path: repo, prefixes: ["ABC"] },
        { path: join(home, "docs"), repo: "org/docs", prefixes: ["ABC", "OTHER-1"] },
      ]),
      linear_projects: '[{"id":"linear-project"}]',
    }));
    const after = JSON.parse(invoke("lead","project-config","--json"));
    assert.equal(after.folders.length, 2);
    assert.equal(after.key, before.key);
    assert.deepEqual(after.linear_projects,[{id:"linear-project"}]);
    assert.deepEqual(JSON.parse(invoke("legacy","config")).tickets,["OUTSIDE-1"]);
    assert.equal(JSON.parse(readFileSync(join(home,"efforts/legacy.json"),"utf8")).burst.profiles.backend.model,"legacy");
    assert.equal(JSON.parse(readFileSync(join(home,"burst.json"),"utf8")).profiles.backend.model,"global");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("saved jj workspace owners survive canonical grouping and ambiguous efforts keep a portfolio row", (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "effort-jj-upgrade-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const names = ["primary", "secondary", "ambiguous", "unrelated"];
  mkdirSync(join(home, "efforts"));
  for (const name of names) {
    const path = join(home, name);
    mkdirSync(path);
    writeFileSync(join(home, "efforts", name + ".json"), JSON.stringify({ session: name, checkout: path }));
  }
  writeFileSync(join(home, "rex"), '#!/bin/sh\necho \'{"sessions":[]}\'\n', { mode: 0o755 });
  const env = { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state"), PATH: home + ":" + process.env.PATH };
  const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { env, encoding: "utf8" }));
  const settings = (name: string, ...args: string[]) => run("-e", name, "project-config", "--json", ...args);
  // Save the same per-directory records produced before jj discovery.
  for (const name of names.slice(0, 2)) settings(name, "--update", JSON.stringify({ name: name + " settings" }));
  const context = join(home, "secondary-context");
  mkdirSync(context);
  settings("secondary", "--update", JSON.stringify({ folders: JSON.stringify([{ path: context }]) }));
  mkdirSync(join(home, "primary/.jj/repo"), { recursive: true });
  for (const name of ["secondary", "ambiguous"]) {
    mkdirSync(join(home, name, ".jj"));
    writeFileSync(join(home, name, ".jj/repo"), "../../primary/.jj/repo");
  }
  for (const name of names.slice(0, 2)) {
    assert.equal(settings(name).name, name + " settings");
    assert.equal(settings(name, "--update", JSON.stringify({ name })).root, join(home, name));
  }
  assert.equal(settings("unrelated").root, join(home, "unrelated"));
  const rows = run("portfolio", "--json");
  assert.equal(rows.length, 4);
  for (const name of names) {
    const row = rows.find((r: { name: string }) => r.name === name);
    if (name === "ambiguous") {
      assert.equal(row.projectKey, undefined);
      assert.ok(row.problems.some((p: string) => p.includes("belongs to multiple projects")));
    } else {
      assert.equal(row.projectKey, JSON.stringify(["local", join(home, name)]));
      assert.ok(!row.problems.some((p: string) => p.includes("multiple projects")));
    }
  }
});

for (const hasProductRecord of [false, true]) {
  test(hasProductRecord ? "ordinary Git selects its exact saved project after git init"
    : "ordinary Git writes its own settings after git init and preserves the nested record", (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "effort-git-settings-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const product = join(home, "product"), module = join(product, "module"), context = join(home, "module-context");
    mkdirSync(module, { recursive: true });
    mkdirSync(context);
    mkdirSync(join(home, "efforts"));
    for (const [session, root] of [["product", product], ["module", module]] as const)
      writeFileSync(join(home, "efforts", session + ".json"), JSON.stringify({ session, project: { host: "local", root } }));
    const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
    const settings = (effort: string, update?: Record<string, string>) => JSON.parse(execFileSync(process.execPath, [
      cli, "-e", effort, "project-config", "--json", ...(update ? ["--update", JSON.stringify(update)] : []),
    ], { env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") }, encoding: "utf8" }));
    settings("module", { name: "Module settings", folders: JSON.stringify([{ path: context }]), "burst.default": "module-profile" });
    const projects = join(home, "projects"), nestedFile = join(projects, readdirSync(projects)[0]!);
    const original = readFileSync(nestedFile);
    if (hasProductRecord) settings("product", { name: "Product settings", "burst.default": "product-profile" });
    execFileSync("git", ["init", "-q", product]);
    if (hasProductRecord) {
      const owner = settings("product");
      assert.deepEqual([owner.root, owner.name, owner.burst.default], [product, "Product settings", "product-profile"]);
    } else {
      const updated = settings("product", { name: "Edited from Product" });
      assert.equal(updated.root, product);
      assert.deepEqual(updated.burst, {});
      assert.equal(readdirSync(projects).length, 2);
    }
    assert.deepEqual(readFileSync(nestedFile), original);
  });
}

test("a project's checkout bootstrap is validated, saved and found from any checkout of its repository", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-project-bootstrap-"));
  try {
    mkdirSync(join(home, "efforts"));
    const repo = join(home, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"]);
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "side", join(home, "side")]);
    writeFileSync(join(home, "efforts", "one.json"), JSON.stringify({ session: "one", project: { host: "local", root: repo } }));
    const module = new URL("./projectConfig.ts", import.meta.url).href;
    const core = new URL("./core.ts", import.meta.url).href;
    const program = `import assert from 'node:assert/strict';
      import {projectConfig,projectConfigUpdate,bootstrapSettings} from ${JSON.stringify(module)};
      import {loadConfig} from ${JSON.stringify(core)};
      const a = loadConfig("one");
      assert.equal(bootstrapSettings(${JSON.stringify(repo)}), null);
      assert.equal(projectConfig(a).bootstrap, undefined);
      assert.throws(()=>projectConfigUpdate(a,{'bootstrap.copy':'["../secrets"]'}),/inside the checkout/);
      assert.throws(()=>projectConfigUpdate(a,{'bootstrap.setup':'3'}),/shell command/);
      assert.throws(()=>projectConfigUpdate(a,{'bootstrap':'{"run":"x"}'}),/copy and setup/);
      const saved = projectConfigUpdate(a,{'bootstrap.copy':'[".env","apps/*/.env"]','bootstrap.setup':'pnpm install'});
      assert.deepEqual(saved.bootstrap,{copy:['.env','apps/*/.env'],setup:'pnpm install'});
      assert.deepEqual(bootstrapSettings(${JSON.stringify(join(home, "side"))}),saved.bootstrap);
      assert.equal(bootstrapSettings(${JSON.stringify(home)}), null);
      projectConfigUpdate(a,{'bootstrap.setup':null,'bootstrap.copy':null});
      assert.equal(bootstrapSettings(${JSON.stringify(repo)}), null);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a Project setup save based on an older setup is refused, and what is saved is normalised (EFT-290, EFT-296)", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-project-setup-"));
  try {
    mkdirSync(join(home, "efforts"));
    const repo = join(home, "repo");
    const docs = join(home, "docs");
    mkdirSync(repo);
    mkdirSync(docs);
    writeFileSync(join(home, "efforts", "one.json"), JSON.stringify({ session: "one", project: { host: "local", root: repo } }));
    const module = new URL("./projectConfig.ts", import.meta.url).href;
    const core = new URL("./core.ts", import.meta.url).href;
    const program = `import assert from 'node:assert/strict';
      import {readFileSync, readdirSync} from 'node:fs';
      import {projectConfig,projectConfigUpdate,STALE_SETUP} from ${JSON.stringify(module)};
      import {loadConfig} from ${JSON.stringify(core)};
      const a = loadConfig("one");
      const stored = () => JSON.parse(readFileSync(${JSON.stringify(join(home, "projects"))} + "/" + readdirSync(${JSON.stringify(join(home, "projects"))})[0], "utf8"));

      // Two forms load the same setup. B saves first; A, still based on the setup it loaded, is refused.
      const loaded = projectConfig(a).setup_revision;
      assert.match(loaded, /^[0-9a-f]{16}$/);
      const b = projectConfigUpdate(a, {name: 'qa-s1-B'}, loaded);
      assert.notEqual(b.setup_revision, loaded);
      assert.throws(() => projectConfigUpdate(a, {name: 'qa-s1-A'}, loaded), {message: STALE_SETUP});
      assert.equal(projectConfig(a).name, 'qa-s1-B');
      // Based on the newer setup, the same save lands. A save of another key does not move the setup revision.
      projectConfigUpdate(a, {name: 'qa-s1-A'}, b.setup_revision);
      const named = projectConfig(a).setup_revision;
      assert.equal(projectConfigUpdate(a, {jj_enabled: 'true'}).setup_revision, named);
      projectConfigUpdate(a, {name: 'after jj'}, named);
      assert.equal(stored().setup_revision, undefined, 'the revision is computed, never stored');

      // Names are trimmed text: a number-like name stays a name.
      assert.equal(projectConfigUpdate(a, {name: '  qa-s1-pad  '}).name, 'qa-s1-pad');
      assert.equal(projectConfigUpdate(a, {name: '2027'}).name, '2027');
      assert.equal(stored().name, '2027');

      // The same folder twice, with a trailing slash, is refused; so is a missing folder and an unbounded ID.
      const folders = (list) => ({folders: JSON.stringify(list)});
      assert.throws(() => projectConfigUpdate(a, folders([{path: ${JSON.stringify(repo)}}, {path: ${JSON.stringify(repo + "/")}}])),
        /Context folder 2 path: Same folder as context folder 1/);
      assert.throws(() => projectConfigUpdate(a, folders([{path: ${JSON.stringify(repo)}}, {path: '/nonexistent/qa-s1/'}])),
        /Context folder 2 path: No folder exists at .nonexistent.qa-s1[.]$/);
      assert.throws(() => projectConfigUpdate(a, {linear_projects: JSON.stringify([{id: 'x'.repeat(2000)}])}),
        /Linear project 1 ID: Use 128 characters or fewer/);
      assert.throws(() => projectConfigUpdate(a, {linear_projects: JSON.stringify([{id: 'p1'}, {id: 'p1'}])}),
        /Linear project 2 ID: Same project as Linear project 1/);
      assert.throws(() => projectConfigUpdate(a, {linear_projects: JSON.stringify([{id: 'p1', name: 'n'.repeat(1000)}])}),
        /Linear project 1 name: Use 128 characters or fewer/);

      // What is stored is the normalised setup: trailing slash gone, prefixes once each, empty optional fields dropped.
      const saved = projectConfigUpdate(a, {
        ...folders([{path: ${JSON.stringify(repo + "/")}, repo: ' me/repo ', prefixes: ['APP', ' APP', '', 'WEB']}, {path: ${JSON.stringify(docs)}, repo: ''}]),
        linear_projects: JSON.stringify([{id: ' p1 ', name: '  '}]),
      });
      const expected = [{path: ${JSON.stringify(repo)}, repo: 'me/repo', prefixes: ['APP', 'WEB']}, {path: ${JSON.stringify(docs)}}];
      assert.deepEqual(saved.folders, expected);
      assert.deepEqual(stored().folders, expected);
      assert.deepEqual(saved.linear_projects, [{id: 'p1'}]);
      // A saved folder that has since gone does not block another edit.
      projectConfigUpdate(a, folders([...expected, {path: ${JSON.stringify(join(home, "gone"))}}].slice(0, 2)));
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("adding, editing and resetting a project profile leaves the project file as it was (EFT-333)", () => {
  const home = mkdtempSync(join(tmpdir(), "effort-project-reset-"));
  try {
    mkdirSync(join(home, "efforts"));
    const folder = join(home, "repo");
    mkdirSync(folder);
    // "old" still holds a profile value from before profiles moved to the project.
    for (const [name, burst] of [["new", {}], ["old", { profiles: { backend: { model: "legacy" } } }]] as const) {
      writeFileSync(join(home, "efforts", name + ".json"), JSON.stringify({ session: name, project: { host: "local", root: folder }, burst }));
    }
    const module = new URL("./projectConfig.ts", import.meta.url).href;
    const burst = new URL("./burst.ts", import.meta.url).href;
    const core = new URL("./core.ts", import.meta.url).href;
    const program = `import assert from 'node:assert/strict';
      import {readFileSync,readdirSync,rmSync} from 'node:fs';
      import {join} from 'node:path';
      import {projectConfigUpdate} from ${JSON.stringify(module)};
      import {loadBurst} from ${JSON.stringify(burst)};
      import {loadConfig} from ${JSON.stringify(core)};
      const cfg = loadConfig("new");
      projectConfigUpdate(cfg, { name: "Shared" });
      const dir = join(process.env.REX_EFFORT_HOME, "projects");
      const file = join(dir, readdirSync(dir).find(name => name.endsWith(".json")));
      const stored = () => JSON.parse(readFileSync(file, "utf8"));
      const original = stored();
      projectConfigUpdate(cfg, { "burst.profiles.qa-s1-p": '{"agent":"claude"}' });
      projectConfigUpdate(cfg, { "burst.profiles.qa-s1-p.agent": '"codex"' });
      assert.equal(loadBurst(cfg).profiles["qa-s1-p"].agent, "codex");
      projectConfigUpdate(cfg, { "burst.profiles.qa-s1-p": null });
      assert.deepEqual(stored(), original);
      // A reset of a key an effort still holds from before keeps the project's say: the old value stays retired.
      projectConfigUpdate(cfg, { "burst.profiles.backend.model": '"project"' });
      projectConfigUpdate(cfg, { "burst.profiles.backend.model": null });
      assert.deepEqual(stored().legacy_resolved, ["burst.profiles.backend.model"]);
      assert.notEqual(loadBurst(cfg).profiles.backend.model, "legacy");
      // Once no effort holds that value, its entry retires nothing and goes with the next save.
      rmSync(join(process.env.REX_EFFORT_HOME, "efforts", "old.json"));
      projectConfigUpdate(cfg, { "burst.profiles.qa-s1-p.agent": '"codex"' });
      projectConfigUpdate(cfg, { "burst.profiles.qa-s1-p": null });
      assert.deepEqual(stored(), original);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: join(home, "state") },
      stdio: "pipe",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
